import { beforeAll, describe, expect, test } from "vite-plus/test";
import type { CapturedLogEvent } from "../../helpers/mock-braintrust-server";
import type { Json } from "../../helpers/normalize";
import { resolveFileSnapshotPath } from "../../helpers/file-snapshot";
import {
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
  findLatestSpan,
  spanInstrumentationName,
} from "../../helpers/trace-selectors";

import { ROOT_NAME, SCENARIO_NAME } from "./scenario.impl.mjs";

type RunOpenAIScenario = (harness: {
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

type RelevantEvent = {
  event: CapturedLogEvent;
  summaryName?: string;
  timingDependent?: boolean;
};

type OperationSpec = {
  childNames: readonly string[];
  nestedChildNames?: readonly string[];
  nestedSpanCount?: number;
  // Leave unset when the output depends on stream timing.
  expectsOutput?: boolean;
  expectsModel?: boolean;
  expectsTimeToFirstToken: boolean;
  expectsError?: boolean;
  minOpenAIMajorVersion?: number;
  name: string;
  operation: string;
  requiresResponsesCompact?: boolean;
  testName: string;
  validate?: (
    span: CapturedLogEvent | undefined,
    operation: CapturedLogEvent | undefined,
  ) => void;
  validateNested?: (spans: CapturedLogEvent[]) => void;
};

const EXPECTED_BATCH_OUTPUTS = new Map<string, string | undefined>([
  ["Reply with exactly ALPHA.", "ALPHA"],
  ["Reply with exactly BRAVO.", "BRAVO"],
  ["Reply with exactly CHARLIE.", undefined],
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function validateStreamFixtureOutput(span: CapturedLogEvent | undefined): void {
  const firstChoice = Array.isArray(span?.output) ? span?.output[0] : undefined;
  const choice = asRecord(firstChoice);
  const message = asRecord(choice?.message);

  expect(choice?.logprobs).toEqual(
    expect.objectContaining({
      content: expect.arrayContaining([
        expect.objectContaining({ token: "NO" }),
        expect.objectContaining({ token: "PE" }),
      ]),
    }),
  );
  expect(message?.refusal).toBe("NOPE");
}

function validateIncompleteResponse(span: CapturedLogEvent | undefined): void {
  expect(span?.row.metadata).toMatchObject({
    incomplete_details: { reason: "max_output_tokens" },
    status: "incomplete",
  });
  expect(span?.metrics?.completion_tokens).toEqual(expect.any(Number));
}

function validateMultipleChoicesStreamOutput(
  span: CapturedLogEvent | undefined,
): void {
  expect(span?.output).toEqual([
    expect.objectContaining({
      index: 0,
      finish_reason: "tool_calls",
      message: expect.objectContaining({
        role: "assistant",
        tool_calls: [
          {
            id: "choice_0_call_0",
            type: "function",
            function: {
              name: "get_weather",
              arguments: '{"location":"Boston"}',
            },
          },
          {
            id: "choice_0_call_1",
            type: "function",
            function: {
              name: "get_weather",
              arguments: '{"location":"Paris"}',
            },
          },
        ],
      }),
    }),
    expect.objectContaining({
      index: 1,
      finish_reason: "tool_calls",
      message: expect.objectContaining({
        role: "assistant",
        tool_calls: [
          {
            id: "choice_1_call_0",
            type: "function",
            function: {
              name: "get_weather",
              arguments: '{"location":"Tokyo"}',
            },
          },
          {
            id: "choice_1_call_1",
            type: "function",
            function: {
              name: "get_weather",
              arguments: '{"location":"Rome"}',
            },
          },
        ],
      }),
    }),
  ]);
}

function validateAudioStreamOutput(span: CapturedLogEvent | undefined): void {
  const firstChoice = Array.isArray(span?.output) ? span.output[0] : undefined;
  const message = asRecord(asRecord(firstChoice)?.message);
  const audio = asRecord(message?.audio);

  expect(typeof audio?.id).toBe("string");
  expect(typeof audio?.expires_at).toBe("number");
  expect(typeof audio?.transcript).toBe("string");
  expect((audio?.transcript as string).length).toBeGreaterThan(0);
  expect(audio).not.toHaveProperty("data");
}

function validateAttachmentInput(
  span: CapturedLogEvent | undefined,
  contentType: string,
): void {
  const serialized = JSON.stringify(span?.input);

  expect(serialized).toContain("braintrust_attachment");
  expect(serialized).toContain(contentType);
}

function validatePdfSummary(span: CapturedLogEvent | undefined): void {
  validateAttachmentInput(span, "application/pdf");
  const choice = asRecord(
    Array.isArray(span?.output) ? span.output[0] : undefined,
  );
  const message = asRecord(choice?.message);

  expect(choice?.finish_reason).toBe("stop");
  expect(message?.refusal ?? null).toBeNull();
  expect(message?.content).toEqual(expect.any(String));
  const summary = message?.content as string;
  expect(summary).toMatch(/\bhoney\s?bees?\b/i);
  expect(summary).toMatch(/\bpollinat\w*\b/i);
  expect(summary).not.toMatch(/\b(can't|cannot|unable|sorry|access)\b/i);
  expect(summary.trim().split(/\s+/).length).toBeLessThanOrEqual(20);
}

function validateAttachmentOutput(
  span: CapturedLogEvent | undefined,
  contentType: string,
): void {
  const serialized = JSON.stringify(span?.output);

  expect(serialized).toContain("braintrust_attachment");
  expect(serialized).toContain(contentType);
}

function validateEmptyMediaOutput(span: CapturedLogEvent | undefined): void {
  expect(span?.output).toEqual({ content: [] });
}

function validateToolOutput(span: CapturedLogEvent | undefined): void {
  const choices = Array.isArray(span?.output) ? span.output : [];
  const toolCalls = choices.flatMap((choice) => {
    const message = asRecord(asRecord(choice)?.message);
    const calls = message?.tool_calls;
    return Array.isArray(calls) ? calls : [];
  });

  expect(toolCalls).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        function: expect.objectContaining({
          name: "get_weather",
        }),
      }),
    ]),
  );
}

function validateChatBatchSpans(spans: CapturedLogEvent[]): void {
  expect(spans.map(batchPrompt).sort()).toEqual(
    [...EXPECTED_BATCH_OUTPUTS.keys()].sort(),
  );
  for (const span of spans) {
    const prompt = batchPrompt(span);
    const firstChoice = Array.isArray(span.output)
      ? asRecord(span.output[0])
      : undefined;
    const message = asRecord(firstChoice?.message);
    const expectedOutput = EXPECTED_BATCH_OUTPUTS.get(prompt);
    if (expectedOutput) {
      expect(message?.content).toBe(expectedOutput);
      expect(span.row.error).toBeUndefined();
    } else {
      expect(span.output).toBeUndefined();
      expect(span.row.error).toContain("Batch fixture request failed");
    }
  }
}

function validateEmbeddingBatchSpans(spans: CapturedLogEvent[]): void {
  expect(spans).toHaveLength(1);
  const span = spans[0];
  expect(span?.input).toEqual({ inputs: [{ content: "Paris" }] });
  expect(span?.output).toEqual({ count: 1 });
  expect(span?.row.error).toBeUndefined();
  expect(span?.metrics).toMatchObject({
    prompt_tokens: expect.any(Number),
    tokens: expect.any(Number),
  });
  expect(span?.metrics?.completion_tokens).toBeUndefined();
}

const OPERATION_SPECS: readonly OperationSpec[] = [
  ...["images", "images-redacted", "images-disabled"].map(
    (mode): OperationSpec => ({
      childNames: ["openai.decisions.create"],
      expectsOutput: true,
      expectsTimeToFirstToken: false,
      minOpenAIMajorVersion: 7,
      name: `openai-decisions-${mode}-operation`,
      operation: `decisions-${mode}`,
      testName: `captures decision ${mode} with stable structure and associations`,
      validate: (span) => {
        const image =
          mode === "images"
            ? {
                type: "braintrust_attachment",
                filename: "attachment.png",
                content_type: "image/png",
                key: expect.any(String),
              }
            : mode === "images-disabled"
              ? undefined
              : "[redacted]";
        expect(span?.span.type).toBe("decision");
        expect(span?.input).toEqual({
          state: [
            {
              role: "user",
              content: [
                { type: "input_text", text: "Compare these two images." },
                ...(image === undefined
                  ? []
                  : [{ type: "input_image", image_url: image }]),
                { type: "input_text", text: "Here is the second image." },
                ...(mode === "images-redacted" || image === undefined
                  ? []
                  : [
                      {
                        type: "input_image",
                        image_url: image,
                      },
                    ]),
              ],
            },
          ],
          questions: [
            {
              id: "same",
              type: "boolean",
              instructions: "Do the two images look the same?",
            },
          ],
        });
        expect(span?.output).toEqual({
          answers: [
            { id: "same", type: "boolean", probability: expect.any(Number) },
          ],
        });
        expect(span?.metrics).toMatchObject({
          prompt_tokens: expect.any(Number),
          completion_tokens: 0,
        });
        expect(JSON.stringify(span?.input)).not.toContain("base64");
      },
    }),
  ),
  {
    childNames: ["openai.decisions.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    minOpenAIMajorVersion: 7,
    name: "openai-decisions-operation",
    operation: "decisions",
    testName:
      "captures typed questions, answers, and usage for decisions.create()",
    validate: (span) => {
      expect(span?.span.type).toBe("decision");
      expect(span?.input).toMatchObject({
        state: "I was charged twice. Please refund the duplicate charge today.",
        questions: [
          { id: "duplicate", type: "boolean" },
          {
            id: "category",
            type: "choice",
            criteria: {
              billing: "Payments and refunds",
              technical: "Technical issues",
            },
          },
          {
            id: "urgency",
            type: "score",
            criteria: [
              { label: "routine", description: "Can wait" },
              { label: "urgent", description: "Needs attention today" },
            ],
          },
        ],
      });
      expect(span?.output).toMatchObject({
        answers: [
          { id: "duplicate", type: "boolean", probability: expect.any(Number) },
          {
            id: "category",
            type: "choice",
            choice: expect.any(String),
            confidence: expect.any(Number),
            probabilities: expect.any(Object),
          },
          {
            id: "urgency",
            type: "score",
            score: expect.any(Number),
            confidence: expect.any(Number),
            probabilities: expect.any(Object),
            legend: { 0: "routine", 1: "urgent" },
          },
        ],
      });
      expect(span?.row.metadata).toMatchObject({ model: "gpt-6-luna" });
      expect(span?.metrics).toMatchObject({
        prompt_tokens: expect.any(Number),
        completion_tokens: expect.any(Number),
        tokens: expect.any(Number),
      });
    },
  },
  {
    childNames: ["openai.decisions.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    minOpenAIMajorVersion: 7,
    name: "openai-decisions-raw-operation",
    operation: "decisions-raw",
    testName: "captures unnamed decisions while preserving raw response access",
    validate: (span) => {
      expect(span?.span.type).toBe("decision");
      expect(span?.input).toMatchObject({
        state: [
          {
            role: "user",
            content: [
              {
                type: "input_text",
                text: "The package arrived intact and on time.",
              },
            ],
          },
        ],
        questions: [
          {
            id: "question_0",
            type: "boolean",
            instructions: "Is this feedback positive?",
          },
        ],
      });
      expect(span?.output).toMatchObject({
        answers: [
          {
            id: "question_0",
            type: "boolean",
            probability: expect.any(Number),
          },
        ],
      });
      expect(span?.row.metadata).toMatchObject({ model: "gpt-6-luna" });
      expect(span?.metrics).toMatchObject({
        prompt_tokens: expect.any(Number),
        completion_tokens: expect.any(Number),
        tokens: expect.any(Number),
      });
    },
  },
  {
    childNames: ["Chat Completion"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    name: "openai-chat-operation",
    operation: "chat",
    testName: "captures trace for client.chat.completions.create()",
  },
  {
    childNames: ["Chat Completion"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    name: "openai-chat-with-response-operation",
    operation: "chat-with-response",
    testName: "captures trace for chat completion with response metadata",
  },
  {
    childNames: ["Chat Completion"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    minOpenAIMajorVersion: 6,
    name: "openai-chat-image-attachment-operation",
    operation: "chat-image-attachment",
    testName: "captures trace for chat completion image attachments",
    validate: (span) => validateAttachmentInput(span, "image/png"),
  },
  {
    childNames: ["Chat Completion"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    minOpenAIMajorVersion: 6,
    name: "openai-chat-pdf-attachment-operation",
    operation: "chat-pdf-attachment",
    testName: "captures trace for chat completion PDF attachments",
    validate: validatePdfSummary,
  },
  {
    childNames: ["Chat Completion"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    name: "openai-chat-tool-operation",
    operation: "chat-tool",
    testName: "captures trace for chat completion tool calls",
    validate: validateToolOutput,
  },
  {
    childNames: ["Chat Completion"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    name: "openai-stream-operation",
    operation: "stream",
    testName:
      "captures trace for client.chat.completions.create({ stream: true })",
  },
  {
    childNames: ["Chat Completion"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    name: "openai-stream-reasoning-operation",
    operation: "stream-reasoning",
    testName:
      "preserves DeepSeek streamed reasoning separately from the answer",
    validate: (span, operation) => {
      const received = operation?.output as {
        reasoning: string;
        content: string;
        reasoningChunks: number;
        usage: {
          prompt_tokens: number;
          completion_tokens: number;
          total_tokens: number;
        };
      };
      expect(received.reasoningChunks).toBeGreaterThan(1);
      expect(received.content.trim()).toBe("9.8");
      expect(span?.output).toMatchObject([
        {
          index: 0,
          finish_reason: "stop",
          message: { role: "assistant", content: received.content },
        },
      ]);
      expect(span?.output).toMatchObject([
        {
          message: { reasoning_content: received.reasoning },
        },
      ]);
      expect(span?.metrics).toMatchObject({
        prompt_tokens: received.usage.prompt_tokens,
        completion_tokens: received.usage.completion_tokens,
        tokens: received.usage.total_tokens,
      });
    },
  },
  {
    childNames: ["Chat Completion"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    name: "openai-stream-audio-operation",
    operation: "stream-audio",
    testName: "captures streamed chat audio transcript",
    validate: validateAudioStreamOutput,
  },
  {
    childNames: ["Chat Completion"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    name: "openai-stream-with-response-operation",
    operation: "stream-with-response",
    testName:
      "captures trace for streamed chat completion with response metadata",
  },
  {
    childNames: ["Chat Completion"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    name: "openai-stream-tool-operation",
    operation: "stream-tool",
    testName: "captures trace for streamed chat completion tool calls",
    validate: validateToolOutput,
  },
  {
    childNames: ["Chat Completion"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    name: "openai-stream-fixture-operation",
    operation: "stream-fixture",
    testName:
      "captures trace for streamed chat completion with logprobs and refusal",
    validate: validateStreamFixtureOutput,
  },
  {
    childNames: ["Chat Completion"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    name: "openai-stream-multiple-choices-operation",
    operation: "stream-multiple-choices",
    testName: "captures all streamed chat completion choices by index",
    validate: validateMultipleChoicesStreamOutput,
  },
  {
    childNames: ["Chat Completion"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    name: "openai-parse-operation",
    operation: "parse",
    testName: "captures trace for chat completion parsing",
    validate: (span) => {
      expect(JSON.stringify(span?.output)).toContain("answer");
    },
  },
  {
    childNames: ["Chat Completion"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    name: "openai-sync-stream-operation",
    operation: "sync-stream",
    testName: "captures trace for client.chat.completions.stream()",
  },
  {
    childNames: ["Embedding"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    name: "openai-embeddings-operation",
    operation: "embeddings",
    testName: "captures trace for client.embeddings.create()",
    validate: (span) => {
      expect(
        typeof (span?.output as { embedding_length?: unknown } | undefined)
          ?.embedding_length,
      ).toBe("number");
    },
  },
  {
    childNames: ["Moderation"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    name: "openai-moderations-operation",
    operation: "moderations",
    testName: "captures trace for client.moderations.create()",
    validate: (span) => {
      expect(Array.isArray(span?.output)).toBe(true);
    },
  },
  {
    childNames: ["openai.images.generate"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    name: "openai-images-generate-operation",
    operation: "images-generate",
    testName: "captures trace for client.images.generate()",
    validate: (span) => validateAttachmentOutput(span, "image/png"),
  },
  {
    childNames: ["openai.images.edit"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    name: "openai-images-edit-operation",
    operation: "images-edit",
    testName: "captures trace for client.images.edit()",
    validate: (span) => {
      validateAttachmentInput(span, "image/png");
      validateAttachmentOutput(span, "image/png");
    },
  },
  {
    childNames: ["openai.images.createVariation"],
    expectsError: true,
    expectsOutput: false,
    expectsTimeToFirstToken: false,
    name: "openai-images-variation-operation",
    operation: "images-variation",
    testName: "captures provider errors for client.images.createVariation()",
    validate: (span) => validateAttachmentInput(span, "image/png"),
  },
  {
    childNames: ["openai.images.generate"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    minOpenAIMajorVersion: 5,
    name: "openai-images-generate-stream-operation",
    operation: "images-generate-stream",
    testName: "captures trace for streamed image generation",
    validate: (span) => validateAttachmentOutput(span, "image/png"),
  },
  {
    childNames: ["openai.images.edit"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    minOpenAIMajorVersion: 5,
    name: "openai-images-edit-stream-operation",
    operation: "images-edit-stream",
    testName: "captures trace for streamed image edits",
    validate: (span) => {
      validateAttachmentInput(span, "image/png");
      validateAttachmentOutput(span, "image/png");
    },
  },
  {
    childNames: ["openai.audio.speech.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    name: "openai-audio-speech-operation",
    operation: "audio-speech",
    testName: "captures trace for client.audio.speech.create()",
    validate: (span) => validateAttachmentOutput(span, "audio/ogg"),
  },
  {
    childNames: ["openai.audio.transcriptions.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    name: "openai-audio-transcription-operation",
    operation: "audio-transcription",
    testName: "captures trace for client.audio.transcriptions.create()",
    validate: (span) => validateAttachmentInput(span, "audio/wav"),
  },
  {
    childNames: ["openai.audio.transcriptions.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    name: "openai-audio-transcription-stream-operation",
    operation: "audio-transcription-stream",
    testName: "captures trace for streamed audio transcription",
    validate: (span) => validateAttachmentInput(span, "audio/wav"),
  },
  {
    childNames: ["openai.audio.translations.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    name: "openai-audio-translation-operation",
    operation: "audio-translation",
    testName: "captures trace for client.audio.translations.create()",
    validate: (span) => validateAttachmentInput(span, "audio/wav"),
  },
  {
    childNames: ["openai.audio.speech.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    name: "openai-audio-speech-reader-operation",
    operation: "audio-speech-reader",
    testName: "captures speech audio consumed through a reader",
    validate: (span) => validateAttachmentOutput(span, "audio/mpeg"),
  },
  {
    childNames: ["openai.audio.speech.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    name: "openai-audio-speech-iterate-operation",
    operation: "audio-speech-iterate",
    testName: "captures speech audio consumed through async iteration",
    validate: (span) => validateAttachmentOutput(span, "audio/mpeg"),
  },
  {
    childNames: ["openai.audio.speech.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    name: "openai-audio-speech-pipe-operation",
    operation: "audio-speech-pipe",
    testName: "captures speech audio consumed through a pipe",
    validate: (span) => validateAttachmentOutput(span, "audio/mpeg"),
  },
  {
    childNames: ["openai.audio.speech.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    name: "openai-audio-speech-cancel-operation",
    operation: "audio-speech-cancel",
    testName: "does not capture partial speech audio after cancellation",
    validate: validateEmptyMediaOutput,
  },
  {
    childNames: ["openai.audio.speech.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    name: "openai-audio-speech-unread-operation",
    operation: "audio-speech-unread",
    testName: "does not capture an unread speech response",
    validate: validateEmptyMediaOutput,
  },
  {
    childNames: ["openai.audio.speech.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    name: "openai-audio-speech-sse-operation",
    operation: "audio-speech-sse",
    testName: "captures trace for speech SSE responses",
    validate: (span) => validateAttachmentOutput(span, "audio/mpeg"),
  },
  {
    childNames: ["openai.batch"],
    nestedChildNames: ["Chat Completion"],
    nestedSpanCount: EXPECTED_BATCH_OUTPUTS.size,
    expectsModel: false,
    expectsOutput: false,
    expectsTimeToFirstToken: false,
    name: "openai-batch-operation",
    operation: "batch",
    testName: "captures resumable OpenAI Batch task and LLM spans",
    validate: (span) => {
      expect(span?.input).toBeUndefined();
      expect(span?.output).toBeUndefined();
    },
    validateNested: validateChatBatchSpans,
  },
  {
    childNames: ["openai.batch"],
    nestedChildNames: ["Embedding"],
    nestedSpanCount: 1,
    expectsModel: false,
    expectsOutput: false,
    expectsTimeToFirstToken: false,
    name: "openai-embedding-batch-operation",
    operation: "embedding-batch",
    testName: "captures OpenAI embedding Batch task and LLM span",
    validate: (span) => {
      expect(span?.input).toBeUndefined();
      expect(span?.output).toBeUndefined();
    },
    validateNested: validateEmbeddingBatchSpans,
  },
  {
    childNames: ["openai.responses.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    name: "openai-responses-operation",
    operation: "responses",
    testName: "captures trace for client.responses.create()",
  },
  {
    childNames: ["openai.responses.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    name: "openai-responses-with-response-operation",
    operation: "responses-with-response",
    testName: "captures trace for client.responses.create().withResponse()",
  },
  {
    childNames: ["openai.responses.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    name: "openai-responses-create-stream-operation",
    operation: "responses-create-stream",
    testName: "captures trace for client.responses.create({ stream: true })",
  },
  {
    childNames: ["openai.responses.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    name: "openai-responses-stream-operation",
    operation: "responses-stream",
    testName: "captures trace for client.responses.stream()",
  },
  {
    childNames: ["openai.responses.create"],
    // The SDK still emits the events it buffered before the caller broke out,
    // so whether the terminal event lands on the span depends on timing.
    expectsTimeToFirstToken: true,
    name: "openai-responses-stream-partial-operation",
    operation: "responses-stream-partial",
    testName:
      "captures trace when breaking out of client.responses.stream() early",
  },
  {
    childNames: ["openai.responses.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    name: "openai-responses-create-stream-incomplete-operation",
    operation: "responses-create-stream-incomplete",
    testName:
      "captures incomplete responses from client.responses.create({ stream: true })",
    validate: validateIncompleteResponse,
  },
  {
    childNames: ["openai.responses.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: true,
    name: "openai-responses-stream-incomplete-operation",
    operation: "responses-stream-incomplete",
    testName: "captures incomplete responses from client.responses.stream()",
    validate: validateIncompleteResponse,
  },
  {
    childNames: ["openai.responses.parse", "openai.responses.create"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    name: "openai-responses-parse-operation",
    operation: "responses-parse",
    testName: "captures trace for client.responses.parse()",
    validate: (span) => {
      const output = JSON.stringify(span?.output);
      expect(output).toContain("reasoning");
      expect(output).toContain("value");
    },
  },
  {
    childNames: ["openai.responses.compact"],
    expectsOutput: true,
    expectsTimeToFirstToken: false,
    name: "openai-responses-compact-operation",
    operation: "responses-compact",
    requiresResponsesCompact: true,
    testName: "captures trace for client.responses.compact()",
  },
] as const;

function supportsResponsesCompact(version: string): boolean {
  const [majorRaw, minorRaw] = version.split(".");
  const major = Number.parseInt(majorRaw ?? "", 10);
  const minor = Number.parseInt(minorRaw ?? "", 10);

  return (
    Number.isFinite(major) &&
    Number.isFinite(minor) &&
    (major > 6 || (major === 6 && minor >= 10))
  );
}

function getOperationSpecs(version: string): OperationSpec[] {
  const compactSupported = supportsResponsesCompact(version);
  const major = Number.parseInt(version.split(".")[0] ?? "", 10);
  return OPERATION_SPECS.filter(
    (spec) =>
      (!spec.requiresResponsesCompact || compactSupported) &&
      (!spec.minOpenAIMajorVersion ||
        (Number.isFinite(major) && major >= spec.minOpenAIMajorVersion)),
  );
}

function pickMetadata(
  metadata: Record<string, unknown> | undefined,
  keys: string[],
): Json {
  if (!metadata) {
    return null;
  }

  const picked = Object.fromEntries(
    keys.flatMap((key) => {
      const value = metadata[key];
      if (value === undefined) {
        return [];
      }

      return [
        [
          key,
          key === "openaiSdkVersion" && typeof value === "string"
            ? "<openai-sdk-version>"
            : (value as Json),
        ],
      ];
    }),
  );

  return Object.keys(picked).length > 0 ? (picked as Json) : null;
}

function isRecord(value: Json | undefined): value is Record<string, Json> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonKeysFromText(value: unknown): string[] {
  if (typeof value !== "string") {
    return [];
  }

  try {
    const parsed = JSON.parse(value) as unknown;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return [];
    }

    return Object.keys(parsed).sort();
  } catch {
    return [];
  }
}

function summarizeInput(input: Json): Json {
  if (typeof input === "string") {
    return {
      kind: "text",
    } satisfies Json;
  }

  if (!Array.isArray(input)) {
    return input === null ? null : ({ kind: typeof input } satisfies Json);
  }

  return input.map((message) => {
    if (!isRecord(message as Json)) {
      return { kind: typeof message } satisfies Json;
    }

    return {
      content_kind: Array.isArray(message.content)
        ? "blocks"
        : typeof message.content,
      role: message.role ?? null,
    } satisfies Json;
  }) satisfies Json;
}

function summarizeChatOutput(output: Json): Json {
  if (!Array.isArray(output)) {
    return null;
  }

  return output.map((choice) => {
    if (!isRecord(choice as Json) || !isRecord(choice.message as Json)) {
      return null;
    }

    return {
      json_keys: jsonKeysFromText(choice.message.content),
      role: choice.message.role ?? null,
    } satisfies Json;
  }) satisfies Json;
}

function summarizeResponsesOutput(
  output: Json,
  options?: {
    // For normalization across SDK versions
    dropEmptyOutputTextMessages?: boolean;
  },
): Json {
  if (!Array.isArray(output)) {
    return null;
  }

  const summaries = output.map((item) => {
    if (!isRecord(item as Json)) {
      return null;
    }

    const content = Array.isArray(item.content) ? item.content : [];
    const contentTypes = content.flatMap((entry) =>
      isRecord(entry as Json) && typeof entry.type === "string"
        ? [entry.type]
        : [],
    );
    const jsonKeys = content.flatMap((entry) =>
      isRecord(entry as Json) ? jsonKeysFromText(entry.text) : [],
    );

    return {
      content_types: contentTypes,
      json_keys: [...new Set(jsonKeys)].sort(),
      role: item.role ?? null,
      status: item.status ?? null,
      type: item.type ?? null,
    } satisfies Json;
  });

  const filtered = options?.dropEmptyOutputTextMessages
    ? summaries.filter((item) => {
        if (!isRecord(item as Json)) {
          return true;
        }

        return !(
          item.role === "assistant" &&
          item.status === "completed" &&
          item.type === "message" &&
          Array.isArray(item.content_types) &&
          item.content_types.length === 1 &&
          item.content_types[0] === "output_text" &&
          Array.isArray(item.json_keys) &&
          item.json_keys.length === 0
        );
      })
    : summaries;

  // Deduplicate identical items — the Responses API occasionally returns
  // duplicate output entries (e.g., two identical "message" items when
  // streaming), which would cause non-deterministic snapshot failures.
  const seen = new Set<string>();
  const deduped: Json[] = [];

  for (const summarized of filtered) {
    const key = JSON.stringify(summarized);
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(summarized);
    }
  }

  return deduped;
}

function summarizeOutput(name: string, output: Json): Json {
  if (name === "Chat Completion") {
    return summarizeChatOutput(output);
  }

  if (name === "Embedding") {
    return isRecord(output)
      ? ({
          embedding_length: output.embedding_length ?? null,
        } satisfies Json)
      : null;
  }

  if (name === "Moderation") {
    return Array.isArray(output)
      ? ({
          flagged_count: output.filter(
            (entry) => isRecord(entry as Json) && entry.flagged === true,
          ).length,
          result_count: output.length,
        } satisfies Json)
      : null;
  }

  if (
    name === "openai.responses.create" ||
    name === "openai.responses.compact"
  ) {
    return summarizeResponsesOutput(output);
  }

  if (name === "openai.responses.parse") {
    return summarizeResponsesOutput(output, {
      dropEmptyOutputTextMessages: true,
    });
  }

  return output === null || output === undefined
    ? null
    : ({ kind: typeof output } satisfies Json);
}

function summarizeOpenAIPayload(
  event: CapturedLogEvent,
  summaryName: string | undefined,
): Json {
  const name = summaryName ?? event.span.name ?? "";
  const fields = spanTreeFields(event);

  return {
    input: summarizeInput(event.input as Json),
    metadata: pickMetadata(
      event.row.metadata as Record<string, unknown> | undefined,
      [
        "model",
        "openaiSdkVersion",
        "operation",
        "provider",
        "scenario",
        "requested_service_tier",
        "served_service_tier",
      ],
    ),
    metrics: fields.metrics as Json,
    name: name || null,
    output: summarizeOutput(name, event.output as Json),
    type: event.span.type ?? null,
  } satisfies Json;
}

function findOpenAISpan(
  events: CapturedLogEvent[],
  parentId: string | undefined,
  names: readonly string[],
) {
  for (const name of names) {
    const spans = findChildSpans(events, name, parentId);
    if (spans.length > 0) {
      return spans.find((span) => span.output !== undefined) ?? spans.at(-1);
    }
  }

  return undefined;
}

function findOpenAISpans(
  events: CapturedLogEvent[],
  parentId: string | undefined,
  names: readonly string[],
) {
  for (const name of names) {
    const spans = findChildSpans(events, name, parentId);
    if (spans.length > 0) {
      return spans;
    }
  }

  return [];
}

function batchPrompt(span: CapturedLogEvent): string {
  const firstMessage = Array.isArray(span.input) ? span.input[0] : undefined;
  const content = asRecord(firstMessage)?.content;
  return typeof content === "string" ? content : "";
}

function buildRelevantEvents(
  events: CapturedLogEvent[],
  operationSpecs: OperationSpec[],
) {
  const relevantEvents: RelevantEvent[] = [
    { event: findLatestSpan(events, ROOT_NAME)! },
  ];

  for (const spec of operationSpecs) {
    const operation = findLatestSpan(events, spec.name)!;
    relevantEvents.push({ event: operation });
    const providerSpan = findOpenAISpan(
      events,
      operation.span.id,
      spec.childNames,
    )!;
    relevantEvents.push({
      event: providerSpan,
      summaryName: spec.childNames[0],
      timingDependent: spec.expectsOutput === undefined,
    });
    if (spec.nestedChildNames) {
      relevantEvents.push(
        ...findOpenAISpans(events, providerSpan.span.id, spec.nestedChildNames)
          .sort((left, right) =>
            batchPrompt(left).localeCompare(batchPrompt(right)),
          )
          .map((event) => ({
            event,
            summaryName: spec.nestedChildNames?.[0],
          })),
      );
    }
  }

  return relevantEvents;
}

function buildSpanTree(
  events: CapturedLogEvent[],
  operationSpecs: OperationSpec[],
): SpanTreeEntry[] {
  return buildRelevantEvents(events, operationSpecs).map(
    ({ event, summaryName, timingDependent }) => {
      const fields = spanTreeFields(event);
      return {
        event,
        fields: {
          // Output, metadata and metrics of timing-dependent spans vary
          // between runs, so only snapshot what the caller passed in.
          ...(timingDependent
            ? { span_attributes: fields.span_attributes, input: fields.input }
            : fields),
          context: event.context,
        },
        name: summaryName ?? event.span.name,
      };
    },
  );
}

export function defineOpenAIInstrumentationAssertions(options: {
  assertPrivateFieldMethodsOperation?: boolean;
  name: string;
  runScenario: RunOpenAIScenario;
  snapshotName: string;
  testFileUrl: string;
  timeoutMs: number;
  version: string;
}): void {
  const operationSpecs = getOperationSpecs(options.version);
  const spanSnapshotPath = resolveFileSnapshotPath(
    options.testFileUrl,
    `${options.snapshotName}.span-tree.json`,
  );
  const testConfig = {
    timeout: options.timeoutMs,
  };

  describe(options.name, () => {
    let events: CapturedLogEvent[] = [];

    beforeAll(async () => {
      await withScenarioHarness(async (harness) => {
        await options.runScenario(harness);
        events = harness.events();
      });
    }, options.timeoutMs);

    test("captures the root trace for the scenario", testConfig, () => {
      const root = findLatestSpan(events, ROOT_NAME);

      expect(root).toBeDefined();
      expect(root?.row.metadata).toMatchObject({
        openaiSdkVersion: options.version,
        scenario: SCENARIO_NAME,
      });
    });

    if (options.assertPrivateFieldMethodsOperation) {
      test(
        "keeps wrapped client private-field methods callable",
        testConfig,
        () => {
          const root = findLatestSpan(events, ROOT_NAME);
          const operation = findLatestSpan(
            events,
            "openai-client-private-fields-operation",
          );

          expect(operation).toBeDefined();
          expect(operation?.row.metadata).toMatchObject({
            operation: "client-private-fields",
          });
          expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
        },
      );
    }

    test("records OpenAI span provenance", testConfig, () => {
      for (const spec of operationSpecs) {
        const operation = findLatestSpan(events, spec.name);
        const span = findOpenAISpan(
          events,
          operation?.span.id,
          spec.childNames,
        );
        expect(spanInstrumentationName(span)).toBe("openai");
        if (spec.nestedChildNames) {
          expect(spec.nestedSpanCount).toBeDefined();
          const nested = findOpenAISpans(
            events,
            span?.span.id,
            spec.nestedChildNames,
          );
          expect(nested).toHaveLength(spec.nestedSpanCount!);
          for (const child of nested) {
            expect(spanInstrumentationName(child)).toBe("openai");
          }
        }
      }
    });

    test(
      "accepts binary JSONL sources for OpenAI Batch traces",
      testConfig,
      () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const operation = findLatestSpan(
          events,
          "openai-batch-binary-jsonl-operation",
        );
        const task = findOpenAISpan(events, operation?.span.id, [
          "openai.batch",
        ]);
        const children = findOpenAISpans(events, task?.span.id, [
          "Chat Completion",
        ]);

        expect(operation).toBeDefined();
        expect(operation?.row.metadata).toMatchObject({
          operation: "batch-binary-jsonl",
        });
        expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
        expect(task?.row.metadata).toMatchObject({
          endpoint: "/v1/chat/completions",
          input_file_id: "file_binary_batch_e2e_fixture",
          provider: "openai",
        });
        expect(task?.span.parentIds).toEqual([operation?.span.id ?? ""]);
        expect(spanInstrumentationName(task)).toBe("openai");
        expect(children).toHaveLength(EXPECTED_BATCH_OUTPUTS.size);
        for (const child of children) {
          expect(child.span.parentIds).toEqual([task?.span.id ?? ""]);
          expect(spanInstrumentationName(child)).toBe("openai");
        }
        validateChatBatchSpans(children);
      },
    );

    for (const spec of operationSpecs) {
      test(spec.testName, testConfig, () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const operation = findLatestSpan(events, spec.name);
        const span = findOpenAISpan(
          events,
          operation?.span.id,
          spec.childNames,
        );

        expect(operation).toBeDefined();
        expect(span).toBeDefined();
        expect(operation?.row.metadata).toMatchObject({
          operation: spec.operation,
        });
        expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
        expect(span?.row.metadata).toMatchObject({
          provider: "openai",
        });
        if (spec.expectsModel !== false) {
          expect(
            typeof (span?.row.metadata as { model?: unknown } | undefined)
              ?.model,
          ).toBe("string");
        }

        if (spec.expectsOutput) {
          expect(span?.output).toBeDefined();
        } else if (spec.expectsOutput === false) {
          expect(span?.output).toBeUndefined();
        }

        if (spec.expectsError) {
          expect(span?.row.error).toEqual(expect.any(String));
        } else {
          expect(span?.row.error).toBeUndefined();
        }

        if (spec.expectsTimeToFirstToken) {
          expect(span?.metrics?.time_to_first_token).toEqual(
            expect.any(Number),
          );
        }

        if (span?.span.name === "openai.responses.create") {
          // SDK helpers such as responses.stream() call responses.create()
          // internally. That request must not log the same response and
          // usage again as a nested span.
          expect(
            findChildSpans(events, "openai.responses.create", span.span.id),
          ).toEqual([]);
        }

        if (spec.nestedChildNames) {
          expect(spec.nestedSpanCount).toBeDefined();
          const nested = findOpenAISpans(
            events,
            span?.span.id,
            spec.nestedChildNames,
          );
          expect(nested).toHaveLength(spec.nestedSpanCount!);
          expect(span?.span.parentIds).toEqual([operation?.span.id ?? ""]);
          for (const child of nested) {
            expect(child.span.parentIds).toEqual([span?.span.id ?? ""]);
            expect(child.row.metadata).toMatchObject({
              model: expect.any(String),
              provider: "openai",
            });
            expect(child.metrics?.time_to_first_token).toBeUndefined();
          }
          spec.validateNested?.(nested);
        }

        spec.validate?.(span, operation);
      });
    }

    test(
      "matches the shared span tree snapshot",
      testConfig,
      async ({ expect }) => {
        await matchSpanTreeSnapshot(
          buildSpanTree(events, operationSpecs),
          spanSnapshotPath,
          {
            snapshotExpect: expect,
            normalize: { omittedKeys: ["prompt_cache_key"] },
          },
        );
      },
    );
  });
}
