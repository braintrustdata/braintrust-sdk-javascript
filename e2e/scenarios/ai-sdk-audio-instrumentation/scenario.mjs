import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { currentSpan, wrapAISDK } from "braintrust";
import { runMain, runTracedScenario } from "../../helpers/provider-runtime.mjs";

const mode = process.env.AI_SDK_AUDIO_MODE;
const aiModule = mode.endsWith("-cjs")
  ? createRequire(import.meta.url)(process.env.AI_SDK_PACKAGE_NAME)
  : await import(process.env.AI_SDK_PACKAGE_NAME);
const { createOpenAI } = await import(process.env.AI_SDK_OPENAI_PACKAGE_NAME);
const ai = mode.startsWith("auto-hook") ? aiModule : wrapAISDK(aiModule);
const outputFormat = process.env.AI_SDK_PACKAGE_NAME.startsWith("ai-sdk-v4")
  ? "wav"
  : "mp3";
const openaiBaseURL =
  process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1";
const openai = createOpenAI({ baseURL: openaiBaseURL });

async function waitFor(condition) {
  for (let i = 0; i < 300 && !condition(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(condition());
}

// AI SDK 7.1 streams audio and runs realtime sessions over WebSockets.
async function runStreamingAudio() {
  const gateway = ai.createGateway({
    baseURL: process.env.BRAINTRUST_E2E_AI_GATEWAY_BASE_URL,
    apiKey: process.env.AI_GATEWAY_API_KEY ?? "cassette-placeholder",
  });
  const pcm = { type: "audio/pcm", rate: 24000 };
  const speech = ai.experimental_streamSpeech({
    model: gateway.speech("elevenlabs/eleven-flash-v2.5"),
    text: "Hello. This is a short streaming test.",
    outputFormat: pcm,
  });
  const chunks = [];
  for await (const chunk of speech.audioStream) chunks.push(chunk);
  const audio = Buffer.concat(chunks);
  assert.ok(audio.byteLength > 24000);
  // Send the generated speech in 200 ms frames, like a live microphone.
  const audioStream = () =>
    new ReadableStream({
      start(controller) {
        for (let i = 0; i < audio.byteLength; i += 9600) {
          controller.enqueue(new Uint8Array(audio.subarray(i, i + 9600)));
        }
        controller.close();
      },
    });

  const transcription = ai.streamTranscription({
    model: gateway.transcription("spacexai/grok-stt"),
    audio: audioStream(),
    inputAudioFormat: pcm,
  });
  assert.match(await transcription.text, /streaming test/i);

  const translation = ai.streamSpeechTranslation({
    model: openai.speechTranslationModel("gpt-realtime-translate"),
    audio: audioStream(),
    inputAudioFormat: pcm,
    targetLanguage: "es",
  });
  assert.ok((await translation.translationText).length > 0);

  // AbstractRealtimeSession always creates a Web Audio playback context. Node
  // has no Web Audio API. The text-only session below never plays audio.
  globalThis.AudioContext ??= class {
    state = "suspended";
    async resume() {}
    async close() {}
  };
  class RealtimeSession extends ai.Experimental_AbstractRealtimeSession {
    setState(key, value) {
      this.state = { ...this.state, [key]: value };
    }
  }
  const events = [];
  // Relay mode connects to the provider WebSocket URL directly.
  const session = new RealtimeSession({
    model: openai.experimental_realtime("gpt-realtime-mini"),
    api: {
      websocket: `${openaiBaseURL.replace(/^http/, "ws")}/realtime?model=gpt-realtime-mini`,
      protocols: [
        "realtime",
        `openai-insecure-api-key.${process.env.OPENAI_API_KEY}`,
      ],
    },
    sessionConfig: {
      instructions: "Reply with one short word.",
      outputModalities: ["text"],
    },
    onEvent: (event) => events.push(event.type),
  });
  await session.connect();
  await waitFor(() => session.state.status === "connected");
  session.sendTextMessage("Say hello.");
  await waitFor(() => events.includes("response-done"));
  await session.close();
  assert.equal(session.state.status, "disconnected");
}

runMain(async () => {
  await runTracedScenario({
    projectNameBase: "tmp-luca",
    rootName: "ai-sdk-audio",
    metadata: { scenario: "ai-sdk-audio-instrumentation" },
    callback: async () => {
      const parent = currentSpan().spanId;
      for (const capture of [false, true]) {
        process.env.BRAINTRUST_CAPTURE_USER_AUDIO_ATTACHMENTS = String(capture);
        process.env.BRAINTRUST_CAPTURE_AGENT_AUDIO_ATTACHMENTS =
          String(capture);
        // Exercise v7's deprecated aliases too. Earlier versions only export aliases.
        const generateSpeech =
          !capture && ai.generateSpeech
            ? ai.generateSpeech
            : ai.experimental_generateSpeech;
        const transcribe =
          !capture && ai.transcribe
            ? ai.transcribe
            : ai.experimental_transcribe;
        const speech = await generateSpeech({
          model: openai.speech("gpt-4o-mini-tts"),
          text: "Hello. This is a short audio test.",
          voice: "alloy",
          outputFormat,
          maxRetries: 0,
        });
        assert.equal(currentSpan().spanId, parent);
        assert.match(
          speech.audio.mediaType ?? speech.audio.mimeType,
          /^audio\/(mpeg|mp3|wav)$/,
        );
        assert.ok(speech.audio.uint8Array.byteLength > 100);
        assert.deepEqual(
          Buffer.from(speech.audio.base64, "base64"),
          Buffer.from(speech.audio.uint8Array),
        );
        // The input is real, decodable speech from the preceding provider call.
        const result = await transcribe({
          model: openai.transcription("gpt-4o-mini-transcribe"),
          audio: capture ? speech.audio.base64 : speech.audio.uint8Array,
          maxRetries: 0,
        });
        assert.equal(currentSpan().spanId, parent);
        assert.match(result.text, /hello/i);
        assert.ok(Array.isArray(result.segments));
      }
      if (ai.experimental_streamSpeech) await runStreamingAudio();
    },
  });
});
