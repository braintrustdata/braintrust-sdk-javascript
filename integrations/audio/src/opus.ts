import type { AudioMiddleware } from "./types";
import type { EncodedPacket, EncodedPackets } from "./packets";

export interface OpusOptions {
  /** Target bitrate in bits per second, from 500 to 512000. Defaults to 64000. */
  bitrate?: number;
  /** Encoder effort from 0 (fastest) to 10. Defaults to 5. */
  complexity?: number;
  /** Encoder tuning. Defaults to `"audio"`; `"voip"` favors speech. */
  application?: "audio" | "voip" | "lowdelay";
}

const OPUS_RATE = 48000;
const APPLICATIONS = ["audio", "voip", "lowdelay"] as const;
/** Frames (20 ms each) encoded between yields to the event loop: 1 s of audio. */
const FRAMES_PER_YIELD = 50;

type Codec = typeof import("@audio/encode-opus/core");
let codec: Promise<Codec> | undefined;

/**
 * Encodes raw PCM segments into Opus packets for a container such as `ogg()`.
 * Accepts 1 or 2 channels of interleaved s16le PCM at 24 or 48 kHz. Encoding
 * runs in 20 ms frames and yields to the event loop after each second of audio.
 * Throws if an option is invalid.
 */
export function opus(
  options: OpusOptions = {},
): AudioMiddleware<Uint8Array, EncodedPackets> {
  const settings = validate({
    bitrate: options.bitrate ?? 64_000,
    complexity: options.complexity ?? 5,
    application: options.application ?? "audio",
  });
  return async function opus(segment, meta, next) {
    if (
      meta.mimeType !== "audio/pcm" ||
      meta.encoding !== "pcm" ||
      meta.attributes?.["pcm.sample_format"] !== "s16le" ||
      meta.attributes?.["pcm.channel_layout"] !== "interleaved"
    )
      throw new Error("opus requires interleaved s16le PCM input");
    const channels = meta.channels.length;
    if (channels !== 1 && channels !== 2)
      throw new Error("opus supports 1 or 2 channels");
    const { createOpusEncoder, createResampler, FRAME } = await (codec ??=
      import("@audio/encode-opus/core"));
    const encoder = await createOpusEncoder({
      channels,
      ...settings,
      // The codec takes kbps.
      bitrate: settings.bitrate / 1000,
    });
    const packets: EncodedPacket[] = [];
    let delay: number;
    let padding: number;
    try {
      if (meta.sampleRate !== 24000 && meta.sampleRate !== OPUS_RATE)
        throw new Error("opus supports 24 or 48 kHz input");
      const resampler = createResampler(meta.sampleRate, channels);
      delay = encoder.lookahead;
      const frame = new Float32Array(FRAME * channels);
      let filled = 0;
      let total = 0;
      const encode = () => {
        frame.fill(0, filled);
        packets.push({ data: encoder.encode(frame), samples: FRAME });
        filled = 0;
      };
      // Samples are 16-bit, so an odd byte offset needs an aligned copy.
      const bytes = segment.byteOffset % 2 ? segment.slice() : segment;
      const pcm = new Int16Array(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength / 2,
      );
      for (const block of resampledBlocks(
        pcm,
        meta.sampleRate,
        channels,
        resampler,
      )) {
        total += block.length / channels;
        for (const sample of block) {
          frame[filled++] = sample;
          if (filled === frame.length) {
            encode();
            if (packets.length % FRAMES_PER_YIELD === 0)
              await yieldToEventLoop();
          }
        }
      }
      // Push the encoder delay out with silence, then trim it when decoding.
      while (packets.length * FRAME < total + delay) encode();
      padding = packets.length * FRAME - total - delay;
    } finally {
      encoder.free();
    }
    return next(
      {
        codec: "opus",
        headers: [opusHead(channels, delay, meta.sampleRate)],
        packets,
        delay,
        padding,
      },
      {
        ...meta,
        sampleRate: OPUS_RATE,
        mimeType: "audio/opus",
        encoding: "opus",
        attributes: {
          // PCM details no longer describe the file; other attributes do.
          ...Object.fromEntries(
            Object.entries(meta.attributes ?? {}).filter(
              ([key]) => !key.startsWith("pcm."),
            ),
          ),
          "opus.bitrate_bps": settings.bitrate,
          "opus.complexity": settings.complexity,
          "opus.application": settings.application,
        },
      },
    );
  };
}

function validate(settings: Required<OpusOptions>): Required<OpusOptions> {
  const { bitrate, complexity, application } = settings;
  if (!Number.isInteger(bitrate) || bitrate < 500 || bitrate > 512_000)
    throw new Error(
      "Opus bitrate must be a whole number of bits per second from 500 to 512000",
    );
  if (!Number.isInteger(complexity) || complexity < 0 || complexity > 10)
    throw new Error("Opus complexity must be an integer from 0 to 10");
  if (!APPLICATIONS.includes(application))
    throw new Error(
      `Opus application must be one of ${APPLICATIONS.map((a) => `"${a}"`).join(", ")}`,
    );
  return settings;
}

/** Loads and compiles the codec ahead of the first segment. */
export function warmOpus(): Promise<void> {
  return (codec ??= import("@audio/encode-opus/core"))
    .then(({ createOpusEncoder }) => createOpusEncoder())
    .then((encoder) => encoder.free());
}

const yieldToEventLoop = () =>
  new Promise<void>((resolve) => setImmediate(resolve));

/** Resample exact-length 100 ms PCM planes, carrying filter state to the tail. */
function* resampledBlocks(
  pcm: Int16Array,
  sampleRate: number,
  channels: number,
  resampler: ReturnType<Codec["createResampler"]>,
) {
  const size = (sampleRate / 10) * channels;
  for (let at = 0; at < pcm.length; at += size) {
    const length = Math.min(size, pcm.length - at) / channels;
    const planes = Array.from({ length: channels }, (_, c) =>
      Float32Array.from(
        { length },
        (_, i) => pcm[at + i * channels + c] / 32768,
      ),
    );
    yield resampler.write(planes);
  }
  yield resampler.flush();
}

/** Opus identification header (RFC 7845 §5.1), channel mapping family 0. */
function opusHead(channels: number, preSkip: number, inputSampleRate: number) {
  const head = new Uint8Array(19);
  const view = new DataView(head.buffer);
  head.set(new TextEncoder().encode("OpusHead"));
  head[8] = 1; // version
  head[9] = channels;
  view.setUint16(10, preSkip, true);
  view.setUint32(12, inputSampleRate, true);
  view.setInt16(16, 0, true); // output gain
  head[18] = 0; // mapping family
  return head;
}
