import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vite-plus/test";
import { _exportsForTestingOnly } from "../../logger/testing";
import { initLogger } from "../../logger/core";
import { registerGenkitInstrumentation } from "./genkit-instrumentation";
import { genkitChannels } from "./genkit-interceptors";

function singleQueueStream<T>(
  chunks: T[],
): AsyncIterable<T> & AsyncIterator<T> {
  let index = 0;
  return {
    async next() {
      await Promise.resolve();
      if (index >= chunks.length) {
        return { done: true, value: undefined };
      }
      return { done: false, value: chunks[index++] };
    },
    [Symbol.asyncIterator]() {
      return this;
    },
  };
}

async function drainMicrotasks(): Promise<void> {
  for (let index = 0; index < 5; index++) {
    await Promise.resolve();
  }
}

async function collectAsync<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const chunks: T[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return chunks;
}

describe("registerGenkitInstrumentation stream patching", () => {
  beforeAll(async () => {
    await _exportsForTestingOnly.simulateLoginForTests();
  });

  beforeEach(() => {
    _exportsForTestingOnly.useTestBackgroundLogger();
    initLogger({
      projectName: "genkit-instrumentation.test.ts",
      projectId: "test-project-id",
    });
  });

  afterEach(() => {
    _exportsForTestingOnly.clearTestBackgroundLogger();
  });

  it("does not consume generateStream chunks before user code reads them", async () => {
    registerGenkitInstrumentation();
    const stream = singleQueueStream([{ text: "hello" }, { text: " world" }]);

    const result = genkitChannels.generateStream.invoke(
      () => ({
        response: Promise.resolve({
          text: "hello world",
          usage: {
            inputTokens: 1,
            outputTokens: 2,
            totalTokens: 3,
          },
        }),
        stream,
      }),
      undefined,
      [{ prompt: "Say hello world." }],
      {},
    );

    await drainMicrotasks();

    await expect(collectAsync(result.stream)).resolves.toEqual([
      { text: "hello" },
      { text: " world" },
    ]);
  });

  it("does not consume action.stream chunks before user code reads them", async () => {
    registerGenkitInstrumentation();
    const stream = singleQueueStream(["first", "second"]);
    const action = Object.assign(() => Promise.resolve(), {
      __action: {
        actionType: "tool",
        name: "streamTool",
      },
    });

    const result = genkitChannels.actionStream.invoke(
      () => ({
        output: Promise.resolve({ done: true }),
        stream,
      }),
      action,
      [{ input: true }],
      {},
    );

    await drainMicrotasks();

    await expect(collectAsync(result.stream)).resolves.toEqual([
      "first",
      "second",
    ]);
  });

  it("records cached and reasoning tokens under the canonical metric names", async () => {
    const logger = _exportsForTestingOnly.useTestBackgroundLogger();
    registerGenkitInstrumentation();

    await genkitChannels.generate.invoke(
      () =>
        Promise.resolve({
          text: "ok",
          usage: {
            inputTokens: 10,
            outputTokens: 5,
            totalTokens: 20,
            cachedContentTokens: 4,
            thoughtsTokens: 5,
          },
        }),
      undefined,
      [{ prompt: "hi" }],
      {},
    );

    const spans = (await logger.drain()) as Record<string, any>[];
    const llm = spans.find(
      (s) => s.span_attributes?.name === "genkit.generate",
    );
    expect(llm?.metrics).toMatchObject({
      prompt_tokens: 10,
      completion_tokens: 5,
      tokens: 20,
      prompt_cached_tokens: 4,
      completion_reasoning_tokens: 5,
    });
    expect(llm?.metrics).not.toHaveProperty("cached_tokens");
    expect(llm?.metrics).not.toHaveProperty("reasoning_tokens");
  });

  it("records the pricing provider and model id instead of the Genkit model reference", async () => {
    const logger = _exportsForTestingOnly.useTestBackgroundLogger();
    registerGenkitInstrumentation();
    const usage = { inputTokens: 1, outputTokens: 2, totalTokens: 3 };

    await genkitChannels.generate.invoke(
      () => Promise.resolve({ text: "ok", usage }),
      undefined,
      [{ model: { name: "googleai/gemini-3.1-flash-lite" }, prompt: "hi" }],
      {},
    );
    const streamResult = genkitChannels.generateStream.invoke(
      () => ({
        response: Promise.resolve({ text: "ok", usage }),
        stream: singleQueueStream([{ text: "ok" }]),
      }),
      undefined,
      [{ model: "googleai/gemini-3.1-flash-lite", prompt: "hi" }],
      {},
    );
    await collectAsync(streamResult.stream);
    await genkitChannels.embed.invoke(
      () => Promise.resolve([{ embedding: [0.1] }]),
      undefined,
      [{ content: "hi", embedder: "googleai/gemini-embedding-001" }],
      {},
    );
    await genkitChannels.embed.invoke(
      () => Promise.resolve([{ embedding: [0.1] }]),
      undefined,
      [{ content: "hi", embedder: { name: "customEmbedder" } }],
      {},
    );
    await drainMicrotasks();

    const spans = (await logger.drain()) as Record<string, any>[];
    const metadataFor = (name: string) =>
      spans
        .filter((span) => span.span_attributes?.name === name)
        .map((span) => span.metadata);
    for (const name of ["genkit.generate", "genkit.generateStream"]) {
      const rows = metadataFor(name);
      expect(rows.length).toBeGreaterThan(0);
      for (const metadata of rows) {
        expect(metadata).toMatchObject({
          model: "gemini-3.1-flash-lite",
          provider: "google",
        });
      }
    }
    expect(new Set(metadataFor("genkit.embed").map((m) => m.model))).toEqual(
      new Set(["gemini-embedding-001", "customEmbedder"]),
    );
    expect(metadataFor("genkit.embed")).toContainEqual(
      expect.objectContaining({
        model: "gemini-embedding-001",
        provider: "google",
      }),
    );
    expect(metadataFor("genkit.embed")).toContainEqual(
      expect.objectContaining({ model: "customEmbedder", provider: "genkit" }),
    );
  });

  it("keeps unmapped model references and the resolved provider", async () => {
    const logger = _exportsForTestingOnly.useTestBackgroundLogger();
    registerGenkitInstrumentation();
    const usage = { inputTokens: 1, outputTokens: 2, totalTokens: 3 };
    const generate = (model: string, resultModel?: string) =>
      genkitChannels.generate.invoke(
        () =>
          Promise.resolve({
            text: "ok",
            usage,
            ...(resultModel ? { model: resultModel } : {}),
          }),
        undefined,
        [{ model, prompt: model }],
        {},
      );

    await generate("myorg/fine-tuned-model");
    await generate("vertexai/claude-sonnet-4@20250514");
    await generate("ollama/llama3");
    // A response that reports the bare model ID keeps the mapped provider.
    await generate("googleai/gemini-3.1-flash-lite", "gemini-3.1-flash-lite");
    await drainMicrotasks();

    const spans = (await logger.drain()) as Record<string, any>[];
    const metadataByPrompt = Object.fromEntries(
      spans
        .filter((span) => span.span_attributes?.name === "genkit.generate")
        .map((span) => [span.input, span.metadata]),
    );
    expect(metadataByPrompt["myorg/fine-tuned-model"]).toMatchObject({
      model: "myorg/fine-tuned-model",
      provider: "genkit",
    });
    expect(metadataByPrompt["vertexai/claude-sonnet-4@20250514"]).toMatchObject(
      { model: "vertexai/claude-sonnet-4@20250514", provider: "genkit" },
    );
    expect(metadataByPrompt["ollama/llama3"]).toMatchObject({
      model: "ollama/llama3",
      provider: "genkit",
    });
    expect(metadataByPrompt["googleai/gemini-3.1-flash-lite"]).toMatchObject({
      model: "gemini-3.1-flash-lite",
      provider: "google",
    });
  });
});
