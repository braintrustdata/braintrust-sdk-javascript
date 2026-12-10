import "./configure.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { initLogger, setFetch, wrapLiveKit, wrapOpenAI } from "braintrust";
import { scopedName } from "../../helpers/provider-runtime.mjs";
import { AudioFrame, dispose } from "@livekit/rtc-node";
const livekit = await import("@livekit/agents");
const { voice, llm, telemetry, initializeLogger } =
  process.env.LIVEKIT_WRAP === "1" ? wrapLiveKit(livekit) : livekit;
initializeLogger({ pretty: false, level: "silent" });
const recording =
  process.env.BRAINTRUST_CAPTURE_USER_AUDIO_ATTACHMENTS === "true" ||
  process.env.BRAINTRUST_CAPTURE_AGENT_AUDIO_ATTACHMENTS === "true";
let provider;
if (process.env.LIVEKIT_OTEL === "unsampled") {
  // An application provider that samples everything out must stay installed.
  const { NodeTracerProvider, AlwaysOffSampler } =
    await import("@opentelemetry/sdk-trace-node");
  provider = new NodeTracerProvider({ sampler: new AlwaysOffSampler() });
  provider.register();
  telemetry.setTracerProvider(provider);
}
const completedUploads = [];
if (process.env.LIVEKIT_SEGMENTS === "1") {
  setFetch(async (input, init) => {
    const response = await fetch(input, init);
    if (
      new URL(
        typeof input === "string" || input instanceof URL ? input : input.url,
      ).pathname === "/attachment/status" &&
      response.ok
    ) {
      const body = JSON.parse(init.body);
      if (body.status?.upload_status === "done")
        completedUploads.push({
          key: body.key,
          playedSamples: output.playedSamples,
        });
    }
    return response;
  });
}
// Attachment bytes go to object storage through the global fetch, as a PUT
// to a signed URL.
if (process.env.LIVEKIT_PROBE_UPLOADS === "1") {
  const upload = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (init?.method === "PUT" && typeof init.body !== "string")
      console.log(JSON.stringify({ uploadedAudio: await probe(init.body) }));
    return upload(input, init);
  };
}
/** Each uploaded file's format, and for Ogg its decoded duration. */
async function probe(body) {
  const file = new Uint8Array(await new Response(body).arrayBuffer());
  return new TextDecoder().decode(file.subarray(0, 4)) === "OggS"
    ? { format: "ogg", decodedMs: oggDurationMs(file) }
    : { format: "raw" };
}
/** Final granule minus the OpusHead pre-skip, at 48 kHz (RFC 7845). */
function oggDurationMs(file) {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const preSkip = view.getUint16(28 + 10, true);
  let granule = 0;
  for (let at = 0; at < file.length;) {
    granule = Number(view.getBigUint64(at + 6, true));
    const count = file[at + 26];
    at += file
      .subarray(at + 27, at + 27 + count)
      .reduce((sum, n) => sum + n, 27 + count);
  }
  return (granule - preSkip) / 48;
}
const logger = initLogger({ projectName: scopedName("e2e-livekit") });
const directMode = process.env.LIVEKIT_DIRECT_CLIENT === "1";
const providerMode = process.env.LIVEKIT_PROVIDER === "1";
class Output extends voice.AudioOutput {
  samples = 0;
  playedSamples = 0;
  interrupted = false;
  didInterrupt = false;
  startedAt = 0;
  constructor() {
    super(24000);
  }
  async captureFrame(frame) {
    await super.captureFrame(frame);
    if (!this.samples) {
      this.interrupted = false;
      if (process.env.LIVEKIT_PLAYBACK_START_DELAY_MS)
        await sleep(Number(process.env.LIVEKIT_PLAYBACK_START_DELAY_MS));
      this.startedAt = Date.now();
      this.onPlaybackStarted(this.startedAt);
    }
    const duration = (frame.samplesPerChannel / frame.sampleRate) * 1000;
    // Ordinary replay reports playout from sample counts. Only pace the sink
    // when recording or testing interruption and session-time segment offsets.
    if (
      process.env.BRAINTRUST_E2E_CASSETTE_MODE !== "replay" ||
      process.env.LIVEKIT_INTERRUPT === "1" ||
      process.env.LIVEKIT_SEGMENTS === "1"
    )
      await sleep(duration);
    this.samples += frame.samplesPerChannel;
    this.playedSamples += frame.samplesPerChannel;
    if (process.env.LIVEKIT_SEGMENTS === "1")
      this.onPlaybackProgressed({
        startedAt: this.startedAt + this.samples / 24 - duration,
        offset: this.samples / 24 - duration,
        duration,
      });
    if (
      process.env.LIVEKIT_INTERRUPT === "1" &&
      this.samples >= 4800 &&
      !this.didInterrupt
    ) {
      this.didInterrupt = true;
      this.clearBuffer();
      void session.interrupt({ force: true }).await;
    }
  }
  flush() {
    super.flush();
    if (!this.interrupted && process.env.LIVEKIT_SEGMENTS !== "1")
      this.onPlaybackProgressed({
        startedAt: this.startedAt,
        offset: 0,
        duration: this.samples / 24,
      });
    if (this.pendingPlayoutSegments > 0)
      this.onPlaybackFinished({
        playbackPosition: this.samples / 24000,
        interrupted: this.interrupted,
      });
    this.samples = 0;
  }
  clearBuffer() {
    this.onPlaybackProgressed({
      startedAt: this.startedAt,
      offset: 0,
      duration: this.samples / 24,
    });
    this.interrupted = true;
    if (this.pendingPlayoutSegments > 0)
      this.onPlaybackFinished({
        playbackPosition: this.samples / 24000,
        interrupted: true,
      });
    this.abandonOpenSegment();
  }
}
const options = {};
const diarized = process.env.LIVEKIT_DIARIZATION === "1";
const discreteStt = process.env.LIVEKIT_DISCRETE_STT === "1";
const streamingStt = process.env.LIVEKIT_STREAMING_STT === "1" || diarized;
let ws;
if (providerMode) {
  const module = await import("@livekit/agents-plugin-openai");
  const { LLM, TTS } =
    process.env.LIVEKIT_WRAP === "1" ? wrapLiveKit(module) : module;
  const { directClient } = await import("./direct-client.mjs");
  const direct = directClient();
  const { default: OpenAI } = await import("openai");
  const client =
    process.env.LIVEKIT_WRAP_PROVIDER === "1"
      ? wrapOpenAI(
          new OpenAI({
            apiKey: process.env.OPENAI_API_KEY ?? "replay",
            baseURL: process.env.OPENAI_BASE_URL,
            maxRetries: 0,
          }),
        )
      : undefined;
  // GPT-5 models only support the default temperature.
  options.llm = new LLM({
    model: "gpt-5.4-nano",
    ...(directMode ? { client: direct } : client ? { client } : {}),
    baseURL: process.env.OPENAI_BASE_URL,
  });
  options.tts = new TTS({
    model: "gpt-4o-mini-tts",
    ...(directMode ? { client: direct } : client ? { client } : {}),
    voice: "alloy",
    baseURL: process.env.OPENAI_BASE_URL,
  });
}
if (discreteStt) {
  const module = await import("@livekit/agents-plugin-openai");
  const { STT } =
    process.env.LIVEKIT_WRAP === "1" ? wrapLiveKit(module) : module;
  const { default: OpenAI } = await import("openai");
  const client =
    process.env.LIVEKIT_WRAP_PROVIDER === "1"
      ? wrapOpenAI(
          new OpenAI({
            apiKey: process.env.OPENAI_API_KEY ?? "replay",
            baseURL: process.env.OPENAI_BASE_URL,
            maxRetries: 0,
          }),
        )
      : undefined;
  const { directClient } = await import("./direct-client.mjs");
  options.stt = new STT({
    model: "gpt-4o-mini-transcribe",
    useRealtime: false,
    baseURL: process.env.OPENAI_BASE_URL,
    ...(directMode ? { client: directClient() } : client ? { client } : {}),
  });
  options.turnDetection = "manual";
} else if (diarized) {
  // Two callers share one microphone; LiveKit Inference labels each speaker.
  const { websocketCassette } = await import("./websocket-cassette.mjs");
  ws = await websocketCassette(
    process.env.LIVEKIT_WS_PATH,
    process.env.BRAINTRUST_E2E_CASSETTE_MODE === "record",
    {
      upstream: "wss://agent-gateway.livekit.cloud",
      // The STT signs its own access token from the LiveKit API key.
      authorization: (request) => request.headers.authorization,
    },
  );
  options.stt = new livekit.inference.STT({
    model: "deepgram/nova-3",
    language: "en",
    // The input's own rate: no resampling, so replayed audio matches exactly.
    sampleRate: 16000,
    modelOptions: { diarize: true },
    baseURL: ws.baseURL,
  });
  options.turnDetection = "manual";
} else if (streamingStt) {
  const { websocketCassette } = await import("./websocket-cassette.mjs");
  ws = await websocketCassette(
    process.env.LIVEKIT_WS_PATH,
    process.env.BRAINTRUST_E2E_CASSETTE_MODE === "record",
  );
  const { STT } = await import("@livekit/agents-plugin-openai");
  options.stt = new STT({
    model: "gpt-4o-mini-transcribe",
    useRealtime: true,
    baseURL: ws.baseURL,
  });
  options.turnDetection = "manual";
}
const session = new voice.AgentSession(options);
let inputController;
if (streamingStt) {
  class Input extends voice.AudioInput {
    source = new ReadableStream({
      start(controller) {
        inputController = controller;
      },
    });
    get stream() {
      return this.source;
    }
    async close() {
      try {
        inputController.close();
      } catch {}
    }
  }
  session.input.audio = new Input();
}
const output = new Output();
const committed = [];
let callerTranscript = "";
session.on("user_input_transcribed", (ev) => {
  if (ev.isFinal) callerTranscript += ev.transcript;
});
session.on("conversation_item_added", (ev) => committed.push(ev.item));
// LiveKit commits a reply even when TTS fails, is empty, or stalls, so the
// call would silently have no agent audio. Keep the reason to report it.
const ttsErrors = [];
session.on("error", (ev) => {
  if (ev.error?.type === "tts_error")
    ttsErrors.push(ev.error.error?.message ?? "tts_error");
});
session.output.audio = output;
const original = output.captureFrame;
try {
  await session.start({
    agent: new voice.Agent({
      instructions: providerMode
        ? "You help customers check orders. Always call lookup_order when an order number is supplied. Answer with one short sentence giving the delivery day."
        : "Fixture playback",
      tools: providerMode
        ? {
            lookup_order: llm.tool({
              description: "Look up an order delivery status.",
              parameters: z.object({
                order_id: z.string(),
              }),
              execute: async ({ order_id }) => ({
                order_id,
                status: "in_transit",
                delivery: "Friday",
              }),
            }),
          }
        : {},
    }),
    record: false,
  });
  if (!recording)
    assert.equal(
      output.captureFrame,
      original,
      "disabled recording must not wrap the sink",
    );
  const audio = new ReadableStream({
    start(controller) {
      controller.enqueue(
        new AudioFrame(new Int16Array(480).fill(1234), 24000, 1, 480),
      );
      controller.close();
    },
  });
  if (providerMode) {
    if (discreteStt) {
      // Submit the fixed recording as one request. VAD-chosen chunks vary with
      // scheduler timing; recognition itself is the boundary under test here.
      const bytes = await readFile(
        new URL("./fixtures/order-24khz.pcm", import.meta.url),
      );
      const pcm = new Int16Array(bytes.length / 2);
      for (let i = 0; i < pcm.length; i++) pcm[i] = bytes.readInt16LE(i * 2);
      const event = await options.stt.recognize(
        new AudioFrame(pcm, 24000, 1, pcm.length),
      );
      await session
        .generateReply({ userInput: event.alternatives[0].text })
        .waitForPlayout();
    } else if (streamingStt) {
      // Mono s16le speech synthesized by OpenAI for fictional callers,
      // followed by two seconds of silence. Order (24 kHz): "Where is my
      // order DEMO 1042?" Two callers (16 kHz, resampled once with LiveKit's
      // resampler): "Hi, I'm calling with my partner, who has a question about
      // our order." (voice coral), 0.8 s of silence, then "Where is order DEMO
      // 1042? It was supposed to arrive this week, and we haven't heard
      // anything." (voice onyx).
      const rate = diarized ? 16000 : 24000;
      const samples = rate / 50; // 20 ms frames
      const bytes = Buffer.concat([
        await readFile(
          new URL(
            diarized
              ? "./fixtures/two-callers-16khz.pcm"
              : "./fixtures/order-24khz.pcm",
            import.meta.url,
          ),
        ),
        Buffer.alloc(rate * 4),
      ]);
      for (let at = 0; at < bytes.length; at += samples * 2) {
        const pcm = new Int16Array(samples);
        for (let i = 0; i < samples && at + i * 2 + 1 < bytes.length; i++)
          pcm[i] = bytes.readInt16LE(at + i * 2);
        inputController.enqueue(new AudioFrame(pcm, rate, 1, samples));
        // Pace microphone frames to preserve capture timing.
        await sleep(20);
      }
      const transcriptDeadline = Date.now() + 15000;
      // Wait for the second caller's last words; numbers may be spelled out.
      while (
        !(diarized ? /heard anything/i : /order/i).test(callerTranscript)
      ) {
        if (Date.now() > transcriptDeadline)
          throw new Error("No final STT transcript");
        await sleep(20);
      }
      session.commitUserTurn();
    } else
      await session
        .generateReply({ userInput: "Hi, could you check order 1042 for me?" })
        .waitForPlayout();
    const deadline = Date.now() + 30000;
    while (
      !committed.some(
        (item) =>
          item.role === "assistant" &&
          (process.env.LIVEKIT_INTERRUPT === "1"
            ? item.interrupted
            : /Friday/i.test(item.textContent ?? "")),
      )
    ) {
      if (Date.now() > deadline) throw new Error("No committed order answer");
      await sleep(20);
    }
    await session.activity?.currentSpeech?.waitForPlayout();
    if (!output.playedSamples)
      throw new Error(
        `TTS produced no agent audio (${ttsErrors.join("; ") || "empty or stalled response"}): the reply was committed without agent audio. When recording, the provider failed during this run; record again.`,
      );
    if (process.env.LIVEKIT_RECOVER === "1") {
      await session
        .generateReply({ userInput: "Sorry, please repeat the delivery day." })
        .waitForPlayout();
      assert(
        committed.at(-1)?.role === "assistant" && !committed.at(-1).interrupted,
      );
      assert.match(committed.at(-1).textContent, /Friday/i);
    }
  } else await session.say("Fixture playback", { audio }).waitForPlayout();
  if (process.env.LIVEKIT_SEGMENTS === "1") {
    console.log(
      JSON.stringify({
        playedDurationMs: output.playedSamples / 24,
        completedUploads,
      }),
    );
  }
  if (streamingStt) await session.input.audio?.close();
  await session.close();
  await logger.flush();
  if (provider) assert.equal(telemetry.tracer.getProvider(), provider);
  // Save or verify the websocket cassette before exiting, which skips `finally`.
  const cassette = ws;
  ws = undefined;
  await cassette?.close();
  // LiveKit's job process exits right after its shutdown callbacks, like this;
  // anything not finished by then is lost.
  await new Promise((resolve) => process.stdout.write("", resolve));
  process.exit(0);
} finally {
  if (streamingStt) await session.input.audio?.close();
  await session.close();
  await provider?.shutdown();
  await dispose();
  await ws?.close();
}
