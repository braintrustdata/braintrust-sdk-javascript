/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vite-plus/test";
import { startAISDKVideoTrace, completeAISDKVideoTrace } from "../ai-sdk-video";
import { currentSpan, initLogger, SpanImpl } from "../logger/core";
import { _exportsForTestingOnly } from "../logger/testing";
import { configureNode } from "../node/config";
import { wrapAISDK } from "./ai-sdk/ai-sdk";

configureNode();

let backgroundLogger: ReturnType<
  typeof _exportsForTestingOnly.useTestBackgroundLogger
>;
beforeEach(async () => {
  await _exportsForTestingOnly.simulateLoginForTests();
  backgroundLogger = _exportsForTestingOnly.useTestBackgroundLogger();
  initLogger({
    projectName: "ai-sdk-audio.test.ts",
    projectId: "test-project-id",
  });
  vi.stubEnv("BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS", "");
  vi.stubEnv("BRAINTRUST_CAPTURE_USER_AUDIO_ATTACHMENTS", "");
  vi.stubEnv("BRAINTRUST_CAPTURE_AGENT_AUDIO_ATTACHMENTS", "");
  vi.stubEnv("BRAINTRUST_CAPTURE_AGENT_VIDEO_ATTACHMENTS", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  _exportsForTestingOnly.clearTestBackgroundLogger();
});

const model = { modelId: "audio-model", provider: "test.audio" };

for (const name of ["generateSpeech", "experimental_generateSpeech"] as const) {
  describe(name, () => {
    test("preserves arguments, receiver, promise, result, and asynchronous context", async () => {
      const audio = {
        mediaType: "audio/mpeg",
        format: "mp3",
        base64: "aGVsbG8=",
      };
      const result = { audio };
      const unrelatedGetter = vi.fn(() => "private");
      const params = {
        get unrelated() {
          return unrelatedGetter();
        },
        model,
        text: "Hello",
        headers: { authorization: "secret" },
        abortSignal: new AbortController().signal,
      };
      let promise: Promise<typeof result>;
      let insideSpan: string;
      const operation = vi.fn(function (this: unknown, actual: typeof params) {
        expect(this).toBe(wrapped);
        expect(actual).toBe(params);
        insideSpan = currentSpan().spanId;
        promise = Promise.resolve().then(() => {
          expect(currentSpan().spanId).toBe(insideSpan);
          return result;
        });
        return promise;
      });
      const wrapped = wrapAISDK({ [name]: operation });
      const parent = currentSpan().spanId;
      const returned = wrapped[name](params);
      expect(returned).toBe(promise!);
      expect(await returned).toBe(result);
      expect(currentSpan().spanId).toBe(parent);
      expect(operation).toHaveBeenCalledOnce();
      expect(unrelatedGetter).not.toHaveBeenCalled();
      const spans = await backgroundLogger.drain();
      expect(spans).toHaveLength(1);
      expect(spans[0]).toMatchObject({
        span_attributes: { name: "generateSpeech", type: "llm" },
        input: { operation: "speech", prompt: "Hello" },
        metadata: { model: "audio-model", provider: "test.audio" },
        output: {
          content: [
            {
              type: "file",
              file: { filename: "audio.mp3", file_data: "<omitted>" },
            },
          ],
        },
      });
      expect(JSON.stringify(spans)).not.toContain("secret");
      expect(JSON.stringify(spans)).not.toContain("aGVsbG8=");
    });
  });
}

for (const [shared, direction, capture] of [
  ["", "true", false],
  ["true", "", false],
  ["true", "false", false],
  ["false", "true", false],
  ["true", "true", true],
  ["1", "1", true],
] as const) {
  test(`speech capture requires both flags (${shared}, ${direction})`, async () => {
    vi.stubEnv("BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS", shared);
    vi.stubEnv("BRAINTRUST_CAPTURE_AGENT_AUDIO_ATTACHMENTS", direction);
    const bytes = vi.fn(() => new Uint8Array([1, 2, 3]));
    const audio = {
      mediaType: "audio/mpeg",
      get uint8Array() {
        return bytes();
      },
    };
    const wrapped = wrapAISDK({
      generateSpeech: async (_params: unknown) => ({ audio }),
    });
    await wrapped.generateSpeech({ model, text: "Hello" });
    const [span] = (await backgroundLogger.drain()) as any[];
    expect(bytes).toHaveBeenCalledTimes(capture ? 1 : 0);
    if (capture)
      expect(span.output.content[0].file.file_data.reference).toMatchObject({
        type: "braintrust_attachment",
        content_type: "audio/mpeg",
      });
    else expect(span.output.content[0].file.file_data).toBe("<omitted>");
  });
}

for (const name of ["transcribe", "experimental_transcribe"] as const) {
  test(`${name} preserves transcription fields and strips transport data`, async () => {
    const result = {
      text: "Hello",
      language: "en",
      durationInSeconds: 1.25,
      segments: [{ text: "Hello", startSecond: 0, endSecond: 1.25 }],
      words: [{ text: "Hello", startSecond: 0, endSecond: 1.25 }],
      responses: [{ headers: { authorization: "secret" }, body: "private" }],
    };
    const operation = vi.fn(async () => result);
    const wrapped = wrapAISDK({ [name]: operation });
    expect(
      await (wrapped[name] as any)({ model, audio: new Uint8Array([1, 2, 3]) }),
    ).toBe(result);
    const [span] = (await backgroundLogger.drain()) as any[];
    expect(span.output).toEqual({
      content: [{ type: "text", text: "Hello" }],
      annotations: {
        language: "en",
        duration: 1.25,
        segments: result.segments,
        words: result.words,
      },
    });
    expect(span.metrics).not.toHaveProperty("duration_seconds");
    expect(span.input.content[0].file.file_data).toBe("<omitted>");
  });
}

for (const audio of [
  new Uint8Array([1, 2, 3]),
  new Uint8Array([1, 2, 3]).buffer,
  "AQID",
  new URL("data:audio/wav;base64,AQID"),
]) {
  test(`captures transcription input ${audio.constructor.name} only with user consent`, async () => {
    vi.stubEnv("BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS", "true");
    vi.stubEnv("BRAINTRUST_CAPTURE_AGENT_AUDIO_ATTACHMENTS", "true");
    const operation = vi.fn(
      async (params: { audio: unknown; model: typeof model }) => {
        expect(params.audio).toBe(audio);
        return { text: "Hello", segments: [] };
      },
    );
    const wrapped = wrapAISDK({ transcribe: operation });
    await wrapped.transcribe({ audio, model });
    let spans = (await backgroundLogger.drain()) as any[];
    expect(spans[0].input.content[0].file.file_data).toBe("<omitted>");
    vi.stubEnv("BRAINTRUST_CAPTURE_USER_AUDIO_ATTACHMENTS", "true");
    await wrapped.transcribe({ audio, model });
    spans = (await backgroundLogger.drain()) as any[];
    expect(spans[0].input.content[0].file.file_data.reference.type).toBe(
      "braintrust_attachment",
    );
  });
}

test("retains remote references without fetching them", async () => {
  const wrapped = wrapAISDK({
    transcribe: async (_params: unknown) => ({ text: "Hello", segments: [] }),
  });
  await wrapped.transcribe({
    model,
    audio: new URL("https://example.com/audio.mp3"),
  });
  const [span] = (await backgroundLogger.drain()) as any[];
  expect(span.input.content[0].file.file_data).toBe(
    "https://example.com/audio.mp3",
  );
});

test("honors span_info and denyOutputPaths", async () => {
  vi.stubEnv("BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS", "true");
  vi.stubEnv("BRAINTRUST_CAPTURE_AGENT_AUDIO_ATTACHMENTS", "true");
  const bytes = vi.fn(() => new Uint8Array([1, 2, 3]));
  const operation = vi.fn(async (_params: unknown) => ({
    audio: {
      get uint8Array() {
        return bytes();
      },
      mediaType: "audio/mpeg",
    },
  }));
  const wrapped = wrapAISDK(
    { generateSpeech: operation },
    { denyOutputPaths: ["content[].file.file_data"] },
  );
  await wrapped.generateSpeech({
    model,
    text: "Hello",
    span_info: { name: "custom-speech", metadata: { custom: true } },
  });
  expect(operation.mock.calls[0][0]).toEqual({ model, text: "Hello" });
  const [span] = (await backgroundLogger.drain()) as any[];
  expect(span).toMatchObject({
    span_attributes: { name: "custom-speech" },
    metadata: { custom: true },
    output: { content: [{ file: { file_data: "<omitted>" } }] },
  });
});

for (const synchronous of [false, true]) {
  test(`preserves ${synchronous ? "synchronous" : "asynchronous"} errors`, async () => {
    const error = new Error("speech failed");
    const operation = vi.fn((_params: unknown) => {
      if (synchronous) throw error;
      return Promise.reject(error);
    });
    const wrapped = wrapAISDK({ generateSpeech: operation });
    if (synchronous)
      expect(() => wrapped.generateSpeech({ model, text: "Hello" })).toThrow(
        error,
      );
    else
      await expect(
        wrapped.generateSpeech({ model, text: "Hello" }),
      ).rejects.toBe(error);
    expect(operation).toHaveBeenCalledOnce();
    const [span] = (await backgroundLogger.drain()) as any[];
    expect(span.error).toContain("speech failed");
    expect(span.metrics.end).toEqual(expect.any(Number));
  });
}

test("captures v4 mimeType and snapshots only the returned byte range", async () => {
  vi.stubEnv("BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS", "true");
  vi.stubEnv("BRAINTRUST_CAPTURE_AGENT_AUDIO_ATTACHMENTS", "true");
  const backing = new Uint8Array([9, 1, 2, 3, 9]);
  const audio = { mimeType: "audio/mp3", uint8Array: backing.subarray(1, 4) };
  const wrapped = wrapAISDK({
    experimental_generateSpeech: async (_params: unknown) => ({ audio }),
  });
  const result = await wrapped.experimental_generateSpeech({
    model,
    text: "Hello",
  });
  expect(result.audio).toBe(audio);
  backing.fill(0);
  const [span] = (await backgroundLogger.drain()) as any[];
  const attachment = span.output.content[0].file.file_data;
  expect(attachment.reference.content_type).toBe("audio/mpeg");
  expect(new Uint8Array(await (await attachment.data()).arrayBuffer())).toEqual(
    new Uint8Array([1, 2, 3]),
  );
});

for (const provider of ["assemblyai", "gladia", "revai", "fal"]) {
  for (const model of [
    { provider: `${provider}.transcription`, modelId: "model" },
    { provider: "gateway", modelId: `${provider}/model` },
    `${provider}/model`,
  ]) {
    for (const name of ["transcribe", "experimental_transcribe"] as const) {
      test(`${name} traces the full awaited operation through ${JSON.stringify(model)}`, async () => {
        const result = { text: "Hello", segments: [] };
        let complete!: () => void;
        const completed = new Promise<void>((resolve) => {
          complete = resolve;
        });
        let promise!: Promise<typeof result>;
        let insideSpan!: string;
        const parent = currentSpan().spanId;
        const operation = vi.fn(function (this: unknown, _params: unknown) {
          expect(this).toBe(wrapped);
          insideSpan = currentSpan().spanId;
          expect(insideSpan).not.toBe(parent);
          promise = completed.then(() => {
            expect(currentSpan().spanId).toBe(insideSpan);
            return result;
          });
          return promise;
        });
        const wrapped = wrapAISDK({ [name]: operation });
        const params = { model, audio: new Uint8Array([1]) };
        expect(wrapped[name](params)).toBe(promise);
        expect(currentSpan().spanId).toBe(parent);
        const pending = await backgroundLogger.drain();
        expect(pending).toHaveLength(1);
        expect(pending[0]).toMatchObject({
          span_id: insideSpan,
          span_attributes: { name: "transcribe", type: "llm" },
          input: { operation: "transcribe" },
        });
        expect(pending[0]).not.toHaveProperty("metrics.end");
        expect(pending[0]).not.toHaveProperty("output");
        complete();
        expect(await promise).toBe(result);
        expect(currentSpan().spanId).toBe(parent);
        expect(operation).toHaveBeenCalledExactlyOnceWith(params);
        const finished = await backgroundLogger.drain();
        expect(finished).toHaveLength(1);
        expect(finished[0]).toMatchObject({
          span_id: insideSpan,
          output: { content: [{ type: "text", text: "Hello" }] },
          metrics: { end: expect.any(Number) },
        });
      });

      test(`${name} preserves rejected promises through ${JSON.stringify(model)}`, async () => {
        const error = new Error("transcription failed");
        let promise!: Promise<never>;
        const operation = vi.fn((_params: unknown) => {
          promise = Promise.reject(error);
          return promise;
        });
        const wrapped = wrapAISDK({ [name]: operation });
        const params = { model, audio: new Uint8Array([1]) };
        expect(wrapped[name](params)).toBe(promise);
        await expect(promise).rejects.toBe(error);
        expect(operation).toHaveBeenCalledExactlyOnceWith(params);
        const spans = await backgroundLogger.drain();
        expect(spans).toHaveLength(1);
        expect(spans[0]).toMatchObject({
          span_attributes: { name: "transcribe", type: "llm" },
          error: expect.stringContaining("transcription failed"),
          metrics: { end: expect.any(Number) },
        });
      });
    }
  }
}

for (const name of ["generateSpeech", "experimental_generateSpeech"] as const) {
  for (const model of [
    { provider: "deepgram.speech", modelId: "aura-2-helena-en" },
    { provider: "gateway", modelId: "deepgram/aura-2-helena-en" },
    "deepgram/aura-2-helena-en",
  ]) {
    test(`${name} does not trace Deepgram callback delivery through ${JSON.stringify(model)}`, async () => {
      const result = { audio: { mediaType: "audio/mpeg" } };
      const parent = currentSpan().spanId;
      const promise = Promise.resolve().then(() => {
        expect(currentSpan().spanId).toBe(parent);
        return result;
      });
      const operation = vi.fn(function (this: unknown, _params: unknown) {
        expect(this).toBe(wrapped);
        expect(currentSpan().spanId).toBe(parent);
        return promise;
      });
      const wrapped = wrapAISDK({ [name]: operation });
      const params = {
        model,
        text: "Hello",
        providerOptions: {
          deepgram: { callback: "https://example.com/callback" },
        },
      };
      expect(wrapped[name](params)).toBe(promise);
      expect(await promise).toBe(result);
      expect(operation).toHaveBeenCalledExactlyOnceWith(params);
      expect(await backgroundLogger.drain()).toHaveLength(0);
    });
  }
}

test("preserves errors when a newer Deepgram adapter rejects speech callback delivery", async () => {
  const error = new Error("providerOptions.deepgram.callback is not supported");
  const promise = Promise.reject(error);
  const operation = vi.fn((_params: unknown) => promise);
  const wrapped = wrapAISDK({ generateSpeech: operation });
  const params = {
    model: { provider: "deepgram.speech", modelId: "aura-2-helena-en" },
    text: "Hello",
    providerOptions: { deepgram: { callback: "https://example.com/callback" } },
  };
  expect(wrapped.generateSpeech(params)).toBe(promise);
  await expect(promise).rejects.toBe(error);
  expect(operation).toHaveBeenCalledExactlyOnceWith(params);
  expect(await backgroundLogger.drain()).toHaveLength(0);
});

test.each([
  { model: { provider: "fal.speech", modelId: "fal-ai/minimax/speech-02-hd" } },
  { model: { provider: "gateway", modelId: "openai/tts-1" } },
  { model: "openai/tts-1" },
  {
    model: { provider: "deepgram.speech", modelId: "aura-2-helena-en" },
    providerOptions: { deepgram: { callback: null, callbackMethod: "POST" } },
  },
])("traces direct speech without a callback: %j", async (options) => {
  const wrapped = wrapAISDK({
    generateSpeech: async (_params: unknown) => ({
      audio: { mediaType: "audio/mpeg" },
    }),
  });
  await wrapped.generateSpeech({ ...options, text: "Hello" });
  const spans = await backgroundLogger.drain();
  expect(spans).toHaveLength(1);
  expect(spans[0]).toMatchObject({
    span_attributes: { name: "generateSpeech" },
  });
});

test("does not trace Deepgram callback delivery", async () => {
  const operation = vi.fn(async (_params: unknown) => ({
    text: "",
    segments: [],
  }));
  const wrapped = wrapAISDK({ transcribe: operation });
  const params = {
    model: { provider: "deepgram.transcription", modelId: "nova-3" },
    audio: new Uint8Array([1]),
    providerOptions: { deepgram: { callback: "https://example.com/callback" } },
  };
  await wrapped.transcribe(params);
  expect(operation).toHaveBeenCalledExactlyOnceWith(params);
  expect(await backgroundLogger.drain()).toHaveLength(0);
});

test.each([
  ["experimental_streamSpeech", "streamSpeech"],
  ["streamTranscription", "streamTranscription"],
  ["experimental_streamTranscribe", "streamTranscription"],
  ["streamSpeechTranslation", "streamSpeechTranslation"],
  ["experimental_streamTranslate", "streamSpeechTranslation"],
])("%s leaves stream ownership with the caller", async (name, spanName) => {
  let claimed = false;
  const stream = new ReadableStream();
  const result = {
    get fullStream() {
      if (claimed) throw new Error("already claimed");
      claimed = true;
      return stream;
    },
    get usage() {
      claimed = true;
      return Promise.resolve({ inputTokens: 2 });
    },
  };
  const ai = wrapAISDK({
    [name]: (_params: { model: typeof model }) => result,
  });
  expect(ai[name]({ model })).toBe(result);
  expect(claimed).toBe(false);
  expect(result.fullStream).toBe(stream);
  expect(() => result.fullStream).toThrow("already claimed");
  await result.usage;
  await new Promise<void>((resolve) => setImmediate(resolve));
  const spans = await backgroundLogger.drain();
  expect(spans).toHaveLength(1);
  expect(spans[0]).toMatchObject({
    span_attributes: { name: spanName },
    metrics: { end: expect.any(Number) },
  });
});

test("ends continuous realtime sessions on disconnect and captures final usage", async () => {
  class RealtimeSession {
    state = {
      status: "connected",
      messages: [],
      session: { usage: { seconds: 4 }, finalization: "confirmed" },
    };
    options = { model, api: { token: "private-token" } };
    async connect() {}
    disconnect() {
      this.state.status = "disconnected";
    }
  }
  const ai = wrapAISDK({
    Experimental_AbstractRealtimeSession: RealtimeSession,
  });
  const session = new ai.Experimental_AbstractRealtimeSession();
  await session.connect();
  session.disconnect();
  session.disconnect();
  const spans = (await backgroundLogger.drain()) as {
    span_id?: string;
    span_attributes?: { name?: string };
  }[];
  expect(spans).toHaveLength(2);
  const parent = spans.find((row) => row.span_attributes?.name === "session");
  expect(parent).toMatchObject({
    span_attributes: { type: "task" },
    metadata: { "audio.schema.version": "3.2.0" },
    metrics: { end: expect.any(Number) },
  });
  expect(
    spans.find((row) => row.span_attributes?.name === "RealtimeSession"),
  ).toMatchObject({
    span_attributes: { name: "RealtimeSession", type: "llm" },
    span_parents: [parent?.span_id],
    metadata: { "audio.scope": "session" },
    metrics: { usage_seconds: 4 },
    output: { finalization: "confirmed" },
  });
  expect(JSON.stringify(spans)).not.toContain("private-token");
});

test.each([true, false])(
  "ends realtime spans with the error of a failed connect (disconnects first: %s)",
  async (disconnectsFirst) => {
    const error = new Error("startup failed");
    class RealtimeSession {
      state = { status: "connecting", messages: [] };
      attempt?: { cause?: Error };
      options = { model };
      async connect() {
        this.attempt = { cause: error };
        if (disconnectsFirst) this.disconnect();
        throw error;
      }
      disconnect() {
        this.state.status = "error";
      }
    }
    const ai = wrapAISDK({
      Experimental_AbstractRealtimeSession: RealtimeSession,
    });
    const session = new ai.Experimental_AbstractRealtimeSession();
    await expect(session.connect()).rejects.toBe(error);
    const spans = await backgroundLogger.drain();
    expect(spans).toHaveLength(2);
    for (const span of spans)
      expect(span).toMatchObject({
        error: expect.stringContaining("startup failed"),
        metrics: { end: expect.any(Number) },
      });
  },
);

test("records responses, tool calls and transcripts of a realtime session", async () => {
  type Message = { role: string; parts: Record<string, unknown>[] };
  class RealtimeSession {
    state = { status: "connected", messages: [] as Message[] };
    onEvent: (event: Record<string, unknown>) => unknown;
    onToolCall: (options: Record<string, any>) => unknown;
    constructor(public options: Record<string, any>) {
      this.onEvent = options.onEvent;
      this.onToolCall = options.onToolCall;
    }
    async connect() {}
    disconnect() {
      this.state.status = "disconnected";
    }
  }
  const ai = wrapAISDK({
    Experimental_AbstractRealtimeSession: RealtimeSession,
  });
  const events: unknown[] = [];
  const session = new ai.Experimental_AbstractRealtimeSession({
    model,
    onEvent: (event: { type: string }) => events.push(event.type),
    onToolCall: async () => ({ temperature: 20 }),
  });
  await session.connect();
  const user = { role: "user", parts: [{ type: "text", text: "Weather?" }] };
  session.state.messages = [user];
  await session.onEvent({ type: "response-created", responseId: "r1" });
  const toolCall = {
    toolCallId: "c1",
    toolName: "get_weather",
    args: { city: "Paris" },
  };
  expect(await session.onToolCall({ toolCall })).toEqual({ temperature: 20 });
  const call = {
    role: "assistant",
    parts: [
      {
        type: "dynamic-tool",
        toolCallId: "c1",
        toolName: "get_weather",
        input: { city: "Paris" },
      },
    ],
  };
  session.state.messages = [user, call];
  await session.onEvent({
    type: "response-done",
    status: "completed",
    usage: { inputTokens: 10, outputTokens: 4, inputAudioTokens: 3 },
  });
  await session.onEvent({ type: "response-created", responseId: "r2" });
  session.state.messages = [
    user,
    call,
    { role: "assistant", parts: [{ type: "text", text: "Sunny." }] },
  ];
  await session.onEvent({
    type: "response-done",
    status: "completed",
    usage: { inputTokens: 20, outputTokens: 2 },
  });
  await session.onEvent({
    type: "input-transcription-completed",
    itemId: "i1",
    transcript: "Thanks",
  });
  session.disconnect();
  expect(events).toEqual([
    "response-created",
    "response-done",
    "response-created",
    "response-done",
    "input-transcription-completed",
  ]);

  const spans = (await backgroundLogger.drain()) as any[];
  const named = (name: string) =>
    spans.filter((span) => span.span_attributes.name === name);
  const [sessionSpan] = named("session");
  expect(named("RealtimeSession")[0]).toMatchObject({
    metrics: {
      prompt_tokens: 30,
      completion_tokens: 6,
      prompt_audio_tokens: 3,
    },
  });
  const responses = named("llm_response");
  expect(responses).toHaveLength(2);
  for (const span of [...responses, ...named("get_weather")])
    expect(span).toMatchObject({
      span_parents: [sessionSpan.span_id],
      metrics: { end: expect.any(Number) },
    });
  expect(responses[0]).toMatchObject({
    span_attributes: { type: "task" },
    input: [{ role: "user", content: "Weather?" }],
    output: [
      {
        role: "assistant",
        tool_calls: [
          {
            id: "c1",
            function: { name: "get_weather", arguments: '{"city":"Paris"}' },
          },
        ],
      },
    ],
    metadata: {
      "contrib.ai-sdk.response_id": "r1",
      "contrib.ai-sdk.response_status": "completed",
    },
  });
  expect(responses[1]).toMatchObject({
    input: [],
    output: [{ role: "assistant", content: "Sunny." }],
  });
  expect(named("get_weather")[0]).toMatchObject({
    span_attributes: { type: "tool" },
    input: { city: "Paris" },
    output: { temperature: 20 },
  });
  expect(named("transcript_received")[0]).toMatchObject({
    span_parents: [sessionSpan.span_id],
    output: [{ role: "user", content: "Thanks" }],
  });
});

test("applies denyOutputPaths to realtime responses and transcripts", async () => {
  type Message = { role: string; parts: Record<string, unknown>[] };
  class RealtimeSession {
    state = { status: "connected", messages: [] as Message[] };
    onEvent: (event: Record<string, unknown>) => unknown;
    constructor(public options: Record<string, any>) {
      this.onEvent = options.onEvent;
    }
    async connect() {}
    disconnect() {
      this.state.status = "disconnected";
    }
  }
  const ai = wrapAISDK(
    { Experimental_AbstractRealtimeSession: RealtimeSession },
    { denyOutputPaths: ["[].content"] },
  );
  const session = new ai.Experimental_AbstractRealtimeSession({ model });
  await session.connect();
  await session.onEvent({ type: "response-created", responseId: "r1" });
  session.state.messages = [
    { role: "assistant", parts: [{ type: "text", text: "Private reply" }] },
  ];
  await session.onEvent({ type: "response-done", status: "completed" });
  await session.onEvent({
    type: "input-transcription-completed",
    itemId: "i1",
    transcript: "Private transcript",
  });
  session.disconnect();

  const spans = (await backgroundLogger.drain()) as any[];
  const output = (name: string) =>
    spans.find((span) => span.span_attributes.name === name)?.output;
  expect(output("llm_response")).toEqual([
    { role: "assistant", content: "<omitted>" },
  ]);
  expect(output("transcript_received")).toEqual([
    { role: "user", content: "<omitted>" },
  ]);
  expect(JSON.stringify(spans)).not.toContain("Private");
});

test("streamed speech capture follows the attachment policy of the call's logger", async () => {
  vi.stubEnv("BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS", "true");
  vi.stubEnv("BRAINTRUST_CAPTURE_AGENT_AUDIO_ATTACHMENTS", "true");
  const audioStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2]));
      controller.close();
    },
  });
  const result = {
    get audioStream() {
      return audioStream;
    },
  };
  const ai = wrapAISDK({
    experimental_streamSpeech: (_params: object) => result,
  });
  const logger = initLogger({
    projectName: "ai-sdk-audio.test.ts",
    projectId: "test-project-id",
    setCurrent: false,
    autoCaptureAttachments: false,
  });
  logger.traced(() =>
    ai.experimental_streamSpeech({
      model,
      text: "Hello",
      outputFormat: { type: "audio/pcm", rate: 24000 },
    }),
  );
  // Read the stream outside the logger's span.
  const reader = result.audioStream.getReader();
  while (!(await reader.read()).done);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const span = ((await backgroundLogger.drain()) as any[]).find(
    (row) => row.span_attributes.name === "streamSpeech",
  );
  expect(span.output).toEqual({
    content: [
      { type: "file", file: { filename: "audio.pcm", file_data: "<omitted>" } },
    ],
  });
});

test("omits streamed speech audio that exceeds the capture bound", async () => {
  vi.stubEnv("BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS", "true");
  vi.stubEnv("BRAINTRUST_CAPTURE_AGENT_AUDIO_ATTACHMENTS", "true");
  const audioStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(16 * 1024 * 1024));
      controller.enqueue(new Uint8Array(16 * 1024 * 1024 + 1));
      controller.close();
    },
  });
  const result = {
    get audioStream() {
      return audioStream;
    },
  };
  const ai = wrapAISDK({
    experimental_streamSpeech: (_params: object) => result,
  });
  ai.experimental_streamSpeech({
    model,
    text: "Hello",
    outputFormat: { type: "audio/mpeg" },
  });
  const reader = result.audioStream.getReader();
  while (!(await reader.read()).done);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const [span] = (await backgroundLogger.drain()) as any[];
  expect(span.output).toEqual({
    content: [
      { type: "file", file: { filename: "audio.mp3", file_data: "<omitted>" } },
    ],
  });
});

test("captures streamed speech audio through the application's reads", async () => {
  vi.stubEnv("BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS", "true");
  vi.stubEnv("BRAINTRUST_CAPTURE_AGENT_AUDIO_ATTACHMENTS", "true");
  const audioStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2]));
      controller.enqueue(new Uint8Array([3]));
      controller.close();
    },
  });
  const result = {
    get audioStream() {
      return audioStream;
    },
    get usage() {
      return Promise.resolve({ inputTokens: 4, outputAudioTokens: 7 });
    },
  };
  const ai = wrapAISDK({
    experimental_streamSpeech: (_params: object) => result,
  });
  ai.experimental_streamSpeech({
    model,
    text: "Hello",
    voice: "alloy",
    outputFormat: { type: "audio/pcm", rate: 24000 },
  });
  const reader = result.audioStream.getReader();
  const chunks: number[] = [];
  for (let read = await reader.read(); !read.done; read = await reader.read())
    chunks.push(...read.value);
  expect(chunks).toEqual([1, 2, 3]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const [span] = (await backgroundLogger.drain()) as any[];
  expect(span).toMatchObject({
    input: {
      operation: "speech",
      prompt: "Hello",
      parameters: { voice: "alloy", format: { type: "audio/pcm" } },
    },
    output: {
      content: [
        {
          type: "file",
          file: {
            filename: "audio.pcm",
            file_data: {
              reference: {
                type: "braintrust_attachment",
                content_type: "audio/pcm",
              },
            },
          },
        },
      ],
    },
    metrics: { prompt_tokens: 4, completion_audio_tokens: 7 },
  });
  expect(span.metrics.end).toEqual(expect.any(Number));
});

test.each([
  ["streamTranscription", "transcribe"],
  ["streamSpeechTranslation", "translate"],
] as const)(
  "%s logs the canonical transcription shape and captures input audio",
  async (name, operation) => {
    vi.stubEnv("BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS", "true");
    vi.stubEnv("BRAINTRUST_CAPTURE_USER_AUDIO_ATTACHMENTS", "true");
    const ai = wrapAISDK({
      [name]: (params: {
        audio: ReadableStream<Uint8Array>;
        [key: string]: unknown;
      }) => {
        const text = (async () => {
          const reader = params.audio.getReader();
          while (!(await reader.read()).done);
          return "Hola";
        })();
        return {
          get text() {
            return operation === "transcribe" ? text : undefined;
          },
          get translationText() {
            return text;
          },
          get sourceText() {
            return operation === "translate"
              ? Promise.resolve("Hello")
              : undefined;
          },
          get language() {
            return operation === "transcribe"
              ? Promise.resolve("es")
              : undefined;
          },
          get durationInSeconds() {
            return Promise.resolve(1.5);
          },
        };
      },
    });
    const audio = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.close();
      },
    });
    const result = ai[name]({
      model,
      audio,
      inputAudioFormat: { type: "audio/pcm", rate: 24000 },
      sourceLanguage: "en",
      targetLanguage: "es",
    });
    expect(await (result.text ?? result.translationText)).toBe("Hola");
    await new Promise<void>((resolve) => setImmediate(resolve));
    const spans = (await backgroundLogger.drain()) as any[];
    const span = spans.find((row) => row.output) ?? spans[0];
    expect(span).toMatchObject({
      span_attributes: { name },
      output: {
        content: [{ type: "text", text: "Hola" }],
        annotations: {
          language: "es",
          duration: 1.5,
          ...(operation === "translate" && { source_text: "Hello" }),
        },
      },
    });
    expect(span.metrics).not.toHaveProperty("usage_seconds");
    const input = [...spans].reverse().find((row) => row.input)?.input;
    expect(input).toMatchObject({
      operation,
      parameters: { language: "en" },
      content: [
        {
          type: "file",
          file: {
            file_data: {
              reference: {
                type: "braintrust_attachment",
                content_type: "audio/pcm",
              },
            },
          },
        },
      ],
    });
  },
);

test("ends steering spans when the message is accepted", async () => {
  const outcome = new Promise(() => {});
  const ai = wrapAISDK({
    experimental_createSteering: () => ({
      steer: (..._args: unknown[]) => outcome,
      queue: (..._args: unknown[]) => outcome,
    }),
  });
  const steering = ai.experimental_createSteering();
  expect(steering.steer("Stop", { id: "m1", interrupt: true })).toBe(outcome);
  expect(steering.queue({ role: "user", content: "Later" })).toBe(outcome);
  const spans = await backgroundLogger.drain();
  expect(spans).toHaveLength(2);
  expect(spans).toContainEqual(
    expect.objectContaining({
      span_attributes: expect.objectContaining({
        name: "Steering.steer",
        type: "function",
      }),
      metadata: expect.objectContaining({ id: "m1", interrupt: true }),
      metrics: expect.objectContaining({ end: expect.any(Number) }),
    }),
  );
  expect(spans).toContainEqual(
    expect.objectContaining({
      span_attributes: expect.objectContaining({ name: "Steering.queue" }),
      metrics: expect.objectContaining({ end: expect.any(Number) }),
    }),
  );
});

test("traces streamTextLowMemory like streamText without claiming the stream", async () => {
  const result = {
    get textStream(): never {
      throw new Error("instrumentation claimed the stream");
    },
    totalUsage: Promise.resolve({ inputTokens: 3, outputTokens: 2 }),
    finishReason: Promise.resolve("stop"),
  };
  const ai = wrapAISDK({
    experimental_streamTextLowMemory: (_params: object) => result,
  });
  expect(ai.experimental_streamTextLowMemory({ model, prompt: "Hello" })).toBe(
    result,
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  const spans = await backgroundLogger.drain();
  expect(spans).toHaveLength(1);
  expect(spans[0]).toMatchObject({
    span_attributes: { name: "streamText", type: "function" },
    input: { prompt: "Hello" },
    metadata: { finish_reason: "stop" },
    metrics: {
      prompt_tokens: 3,
      completion_tokens: 2,
      end: expect.any(Number),
    },
  });
});

test("finishes an explicitly captured video job on its original span", async () => {
  const context = await startAISDKVideoTrace({
    params: { model: "video/model", prompt: "A bird" },
    startTime: 10,
  });
  expect(context).toBeDefined();
  await completeAISDKVideoTrace({
    context: context!,
    result: { status: "pending" },
  });
  const result = {
    status: "completed",
    videos: [
      {
        type: "url",
        mediaType: "video/mp4",
        url: "https://username:secret@cdn.example.com/clip.mp4?token=secret#secret",
      },
    ],
  } as const;
  for (let i = 0; i < 2; i++)
    await completeAISDKVideoTrace({
      context: context!,
      result: { ...result, videos: [...result.videos] },
      endTime: 20,
    });
  const spans = await backgroundLogger.drain();
  expect(spans).toHaveLength(1);
  expect(spans[0]).toMatchObject({
    metrics: { start: 10, end: 20 },
    output: {
      content: [
        {
          type: "file",
          file: {
            filename: "file.mp4",
            file_data: "https://cdn.example.com/clip.mp4",
          },
        },
      ],
    },
  });
  expect(JSON.stringify(spans)).not.toContain("secret");
});

test("completes video capture with the attachment setting of the submitting logger", async () => {
  vi.stubEnv("BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS", "true");
  vi.stubEnv("BRAINTRUST_CAPTURE_AGENT_VIDEO_ATTACHMENTS", "true");
  const result = {
    status: "completed",
    videos: [
      { type: "binary", mediaType: "video/mp4", data: new Uint8Array([1]) },
    ],
  } as const;
  const complete = async (logger?: ReturnType<typeof initLogger>) => {
    const start = () =>
      startAISDKVideoTrace({ params: { model: "video/model", prompt: "A" } });
    const context = await (logger ? logger.traced(start) : start());
    // Complete outside the submitting logger's span.
    await completeAISDKVideoTrace({
      context: context!,
      result: { ...result, videos: [...result.videos] },
    });
    const spans = (await backgroundLogger.drain()) as any[];
    return spans.find((span) => span.span_attributes.name === "generateVideo")
      .output.content[0].file.file_data;
  };
  expect(
    await complete(
      initLogger({
        projectName: "ai-sdk-audio.test.ts",
        projectId: "test-project-id",
        setCurrent: false,
        autoCaptureAttachments: false,
      }),
    ),
  ).toBe("<omitted>");
  expect(await complete()).toMatchObject({
    reference: { type: "braintrust_attachment", content_type: "video/mp4" },
  });
});

test("ignores invalid video contexts", async () => {
  await completeAISDKVideoTrace({
    context: "not a context",
    result: { status: "error", error: "failed" },
  });
  expect(await backgroundLogger.drain()).toHaveLength(0);
});

test("returns no video context when the span cannot be exported", async () => {
  vi.spyOn(SpanImpl.prototype, "export").mockRejectedValueOnce(
    new Error("export failed"),
  );
  await expect(
    startAISDKVideoTrace({ params: { model: "video/model", prompt: "A" } }),
  ).resolves.toBeUndefined();
});

test("detects raw image types of video inputs", async () => {
  vi.stubEnv("BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS", "true");
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
  const webp = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50,
  ]);
  const context = await startAISDKVideoTrace({
    params: {
      model: "video/model",
      prompt: { text: "A", image: jpeg },
      frameImages: [{ frameType: "first", image: webp }],
    },
  });
  await completeAISDKVideoTrace({
    context: context!,
    result: { status: "completed", videos: [] },
  });
  const [span] = (await backgroundLogger.drain()) as any[];
  expect(
    span.input.content.map(
      (part: any) => part.image_url.url.reference.content_type,
    ),
  ).toEqual(["image/jpeg", "image/webp"]);
});

test("traces video generation for direct and job models", async () => {
  const file = {
    mediaType: "video/mp4",
    get uint8Array(): Uint8Array {
      throw new Error("unrequested video bytes");
    },
  };
  const result = { videos: [file] };
  const ai = wrapAISDK({
    experimental_generateVideo: async (_params: object) => result,
  });
  const direct = {
    modelId: "video-model",
    provider: "test.video",
    doGenerate() {},
  };
  const job = { ...direct, doStart() {}, doStatus() {} };
  for (const options of [
    { model: direct },
    { model: job, poll: {} },
    { model: "video/model" },
    { model: "video/model", poll: {} },
  ]) {
    expect(
      await ai.experimental_generateVideo({ ...options, prompt: "A bird" }),
    ).toBe(result);
  }
  const spans = await backgroundLogger.drain();
  expect(spans).toHaveLength(4);
  for (const span of spans)
    expect(span).toMatchObject({
      input: { operation: "generate", prompt: "A bird" },
      output: {
        content: [
          {
            type: "file",
            file: { filename: "file.mp4", file_data: "<omitted>" },
          },
        ],
      },
    });
});

test.each([
  ["BRAINTRUST_CAPTURE_AGENT_AUDIO_ATTACHMENTS", false],
  ["BRAINTRUST_CAPTURE_AGENT_VIDEO_ATTACHMENTS", true],
])("generated video capture with %s: %s", async (flag, captured) => {
  vi.stubEnv("BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS", "true");
  vi.stubEnv(flag, "true");
  const ai = wrapAISDK({
    experimental_generateVideo: async (_params: object) => ({
      videos: [{ mediaType: "video/mp4", uint8Array: new Uint8Array([1]) }],
    }),
  });
  await ai.experimental_generateVideo({ model: "video/model", prompt: "A" });
  const [span] = (await backgroundLogger.drain()) as any[];
  const fileData = span.output.content[0].file.file_data;
  if (captured)
    expect(fileData).toMatchObject({
      reference: { type: "braintrust_attachment", content_type: "video/mp4" },
    });
  else expect(fileData).toBe("<omitted>");
});
