import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vite-plus/test";
import { ogg } from "./ogg";
import { opus } from "./opus";
import { inTurns } from "./turns";
import type { AudioSegmentMeta } from "./types";

type Core = typeof import("@audio/encode-opus/core");
type Step = "piece" | "packet";

/** The work done, in order, with the event loop turn it ran in. */
let log: { step: Step; turn: number }[] = [];
let turn = 0;
let ticker: NodeJS.Immediate;
let onStep = (_step: Step, _channels: number) => {};
let onTurn = () => {};
const realSetImmediate = setImmediate;
function record(step: Step, channels: number) {
  log.push({ step, turn });
  onStep(step, channels);
}

// The real codec, recording each piece it resamples and each packet it encodes.
vi.mock("@audio/encode-opus/core", async (importOriginal) => {
  const core = await importOriginal<Core>();
  const createResampler: Core["createResampler"] = (...args) => {
    const resampler = core.createResampler(...args);
    return {
      ...resampler,
      write(chunk) {
        record("piece", chunk.length);
        return resampler.write(chunk);
      },
    };
  };
  const createOpusEncoder: Core["createOpusEncoder"] = async (...args) => {
    const encoder = await core.createOpusEncoder(...args);
    return {
      ...encoder,
      encode(frame) {
        record("packet", encoder.channels);
        return encoder.encode(frame);
      },
    };
  };
  return { ...core, createResampler, createOpusEncoder };
});

const meta: AudioSegmentMeta = {
  index: 0,
  startOffsetMs: 0,
  durationMs: 1000,
  sampleRate: 24000,
  channels: [{ sources: ["user"] }, { sources: ["agent"] }],
  mimeType: "audio/pcm",
  encoding: "pcm",
  attributes: {
    "pcm.sample_format": "s16le",
    "pcm.channel_layout": "interleaved",
  },
};

/** Encodes one second of audio into an Ogg file, as one recording does. */
function encode(
  input = meta,
  store = async (segment: Uint8Array, m: AudioSegmentMeta) => ({
    segment,
    meta: m,
  }),
) {
  const channels = input.channels.length;
  const pcm = new Uint8Array(24000 * 2 * channels);
  return opus()(pcm, input, async (packets, m) => ogg()(packets, m, store));
}

beforeEach(async () => {
  await encode(); // Load the codec first.
  log = [];
  turn = 0;
  // Never a fake one: clearing it for real would break `setImmediate` on Node 22.
  ticker = realSetImmediate(function tick() {
    turn++;
    onTurn();
    ticker = realSetImmediate(tick);
  });
});
afterEach(() => {
  clearImmediate(ticker);
  onStep = () => {};
  onTurn = () => {};
});

test.each([
  { recordings: 1, turnMs: 0 },
  { recordings: 2, turnMs: 0 },
  { recordings: 8, turnMs: 0 },
  { recordings: 8, turnMs: 5 },
  { recordings: 8, turnMs: 1000 },
])(
  "$recordings recordings share 4 ms per event loop turn when other work takes $turnMs ms",
  async ({ recordings, turnMs }) => {
    // On this clock, encoding 100 ms of audio or packaging a file takes 1 ms.
    let clock = 0;
    const perTurn = new Map<number, number>();
    const work = () => {
      clock++;
      perTurn.set(turn, (perTurn.get(turn) ?? 0) + 1);
    };
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    // Each Ogg file starts with a random serial number.
    const packaged = vi.spyOn(Math, "random").mockImplementation(() => {
      work();
      return 0.5;
    });
    onTestFinished(() => void vi.restoreAllMocks());
    onStep = (step) => {
      if (step === "piece") work();
    };
    onTurn = () => (clock += turnMs);
    await Promise.all(Array.from({ length: recordings }, () => encode()));
    expect(log.filter(({ step }) => step === "piece")).toHaveLength(
      10 * recordings,
    );
    expect(packaged).toHaveBeenCalledTimes(recordings);
    expect(Math.max(...perTurn.values())).toBe(4);
  },
);

/** Encodes a file. False if it never finishes, however long it is given. */
async function finishes(encoding: () => unknown) {
  let done = false;
  const finishing = Promise.resolve(encoding()).then(() => (done = true));
  for (let i = 0; i < 1000 && !done; i++)
    await new Promise((resolve) => realSetImmediate(resolve));
  return { done, finishing };
}

test("encoding finishes while timers are faked, and after they are restored", async () => {
  onTestFinished(() => void vi.useRealTimers());
  vi.useFakeTimers();
  expect((await finishes(() => encode())).done).toBe(true);
  vi.useRealTimers();
  expect((await finishes(() => encode())).done).toBe(true);
});

test("encoding recovers once timers faked before the package loaded are restored", async () => {
  onTestFinished(() => {
    vi.useRealTimers();
    vi.resetModules();
  });
  vi.useFakeTimers();
  vi.resetModules();
  const fresh = await import("./opus");
  const input = new Uint8Array(24000 * 4);
  const later = () =>
    fresh.opus()(input, meta, async (_packets, m) => ({
      segment: input,
      meta: m,
    }));
  const stuck = await finishes(later);
  vi.useRealTimers();
  expect((await finishes(later)).done).toBe(true);
  // The recording that was waiting finishes with it.
  await stuck.finishing;
});

test("a recording that fails or never settles does not hold up the others", async () => {
  const mono = { ...meta, channels: [{ sources: ["user"] }] };
  let packets = 0;
  onStep = (step, channels) => {
    if (channels === 1 && step === "packet" && ++packets === 20)
      throw new Error("boom");
  };
  let stored = false;
  void encode(meta, () => {
    stored = true;
    return new Promise(() => {});
  });
  const failing = expect(encode(mono)).rejects.toThrow("boom");
  const healthy = await Promise.all([encode(), encode()]);
  await failing;
  expect(stored).toBe(true);
  for (const { meta: output } of healthy) expect(output.encoding).toBe("opus");
  // Encoding still works for whatever comes next.
  await expect(encode()).resolves.toBeDefined();
});

test("turns are shared with other packages, and survive a waiter that throws", async () => {
  const shared: { waiting: (() => void)[]; armed: number } = Reflect.get(
    globalThis,
    Symbol.for("braintrust.audio.turns"),
  );
  const order: string[] = [];
  const work = function* (name: string) {
    order.push(name);
    yield;
    order.push(name);
    return name;
  };
  const uncaught = vi.fn();
  const listeners = process.listeners("uncaughtException");
  process.removeAllListeners("uncaughtException");
  process.once("uncaughtException", uncaught);
  onTestFinished(() => {
    process.removeAllListeners("uncaughtException");
    for (const listener of listeners) process.on("uncaughtException", listener);
  });
  const first = inTurns(work("a"));
  shared.waiting.push(() => {
    order.push("other");
    throw new Error("bad waiter");
  });
  expect(await Promise.all([first, inTurns(work("b"))])).toEqual(["a", "b"]);
  expect(order).toEqual(["a", "other", "b", "a", "b"]);
  expect(uncaught).toHaveBeenCalledOnce();
  expect(shared.waiting).toEqual([]);
});
