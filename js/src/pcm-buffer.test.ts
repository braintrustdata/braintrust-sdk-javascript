import { expect, test } from "vite-plus/test";
import { PcmBuffer } from "./pcm-buffer";

const MAX = Number.MAX_SAFE_INTEGER;
// Without a chunk-sized limit, a partial flush consumes everything through the cut.
const all = { maxBytes: MAX, partial: true };
function bytes(result: ReturnType<PcmBuffer["flush"]>) {
  const mixing = result!.read();
  let mix = mixing.next();
  while (!mix.done) mix = mixing.next();
  return Buffer.from(mix.value);
}
const samples = (data: Buffer) =>
  Array.from({ length: data.length / 2 }, (_, i) => data.readInt16LE(i * 2));
const mono = (sampleRate: number, offsetMs = 0, channel = 0) => ({
  sampleRate,
  channels: 1,
  channel,
  offsetMs,
});

test("positioned sources are downmixed and resampled onto separate channels with silent gaps", () => {
  const audio = new PcmBuffer({
    sampleRate: 24000,
    channels: 2,
  });
  audio.write(new Int16Array([100, 300, 300, 500]), {
    sampleRate: 12000,
    channels: 2,
    channel: 0,
    offsetMs: 0,
  });
  audio.write(new Int16Array([-1, -2]), mono(24000, 2 / 24, 1));
  const result = audio.flush(all);
  expect(samples(bytes(result))).toEqual([200, 0, 300, 0, 400, -1, 400, -2]);
  expect(result).toMatchObject({
    channels: [0, 1],
    startOffsetMs: 0,
    endOffsetMs: 4 / 24,
  });
  expect(audio.bufferedByteLength).toBe(0);
});

test("writes copy input and flushes cannot be changed by later writes", () => {
  const audio = new PcmBuffer({ sampleRate: 1000, channels: 1 });
  const source = new Int16Array([1, 2, 3, 4]);
  audio.write(source, mono(1000));
  source.fill(0);
  // Later writes win at overlaps.
  audio.write(new Int16Array([9, 8]), mono(1000, 1));
  const first = audio.flush({ ...all, endOffsetMs: 2 });
  expect(samples(bytes(first))).toEqual([1, 9]);
  expect(() => audio.write(new Int16Array([7]), mono(1000, 1))).toThrow(
    "capture_clock_discontinuity",
  );
  const rest = audio.flush(all);
  expect(samples(bytes(rest))).toEqual([8, 4]);
  expect(rest!.startOffsetMs).toBe(first!.endOffsetMs);
});

test("cuts preserve resampled audio sample-for-sample", () => {
  const whole = new PcmBuffer({ sampleRate: 24000, channels: 2 });
  const split = new PcmBuffer({ sampleRate: 24000, channels: 2 });
  const source = Int16Array.from(
    { length: 4410 },
    (_, i) => ((i * 157) % 60001) - 30000,
  );
  for (const audio of [whole, split]) audio.write(source, mono(44100, 0, 1));
  const pieces = [];
  for (const endOffsetMs of [7 / 24, 13.5, 33.125, 99, 100])
    pieces.push(bytes(split.flush({ ...all, endOffsetMs })));
  expect(Buffer.concat(pieces)).toEqual(bytes(whole.flush(all)));
  expect(split.bufferedByteLength).toBe(0);
});

test("bounds storage and output allocation without consuming data on failure", () => {
  const audio = new PcmBuffer({
    sampleRate: 1000,
    channels: 1,
    maxBufferBytes: 4,
  });
  audio.write(new Int16Array([1, 2]), mono(1000));
  expect(() => audio.write(new Int16Array([3]), mono(1000, 2))).toThrow(
    "capture_byte_limit",
  );
  expect(audio.bufferedByteLength).toBe(4);
  expect(samples(bytes(audio.flush(all)))).toEqual([1, 2]);
  audio.write(new Int16Array([7]), mono(1000, 1000000));
  expect(() => audio.flush(all)).toThrow("capture_byte_limit");
  expect(audio.flush({ ...all, endOffsetMs: 1000000 })).toBeUndefined();
  expect(samples(bytes(audio.flush(all)))).toEqual([7]);
});

test("a cut allocates its output only when it is mixed", () => {
  const audio = new PcmBuffer({ sampleRate: 1000, channels: 1 });
  const MiB = 1024 * 1024;
  audio.write(new Int16Array(4 * MiB), mono(1000));
  const before = process.memoryUsage().arrayBuffers;
  const cut = audio.flush(all);
  expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(MiB);
  expect(bytes(cut)).toHaveLength(8 * MiB);
});

test("rejects invalid formats, incomplete frames, cuts and byte limits", () => {
  expect(() => new PcmBuffer({ sampleRate: 0, channels: 1 })).toThrow();
  expect(() => new PcmBuffer({ sampleRate: 24000, channels: 0 })).toThrow();
  const audio = new PcmBuffer({ sampleRate: 24000, channels: 2 });
  const stereo = { sampleRate: 24000, channels: 2, channel: 0, offsetMs: 0 };
  expect(() => audio.write(new Int16Array([1]), stereo)).toThrow(
    "incomplete_pcm_frame",
  );
  expect(() =>
    audio.write(new Int16Array([1, 2]), { ...stereo, channel: 2 }),
  ).toThrow("unsupported_audio_format");
  expect(() =>
    audio.write(new Int16Array([1, 2]), { ...stereo, offsetMs: NaN }),
  ).toThrow("unsupported_audio_format");
  audio.write(new Int16Array([1, 2]), stereo);
  for (const endOffsetMs of [1000, -1])
    expect(() => audio.flush({ ...all, endOffsetMs })).toThrow(
      "invalid_digest_offset",
    );
  for (const maxBytes of [0, -1, 1.5, NaN, Infinity, MAX + 1])
    expect(() => audio.flush({ maxBytes })).toThrow(
      "invalid_digest_byte_limit",
    );
  expect(audio.bufferedByteLength).toBe(2);
});

test("byte-limited flushes wait for confirmed full chunks and flush a final remainder", () => {
  const audio = new PcmBuffer({ sampleRate: 1000, channels: 2 });
  const source = Int16Array.from({ length: 6 }, (_, i) => i + 1);
  audio.write(source, mono(1000));
  expect(audio.flush({ maxBytes: 8, endOffsetMs: 1 })).toBeUndefined();
  const first = audio.flush({ maxBytes: 8, endOffsetMs: 3 });
  expect(first).toMatchObject({ startOffsetMs: 0, endOffsetMs: 2 });
  expect(audio.flush({ maxBytes: 8, endOffsetMs: 3 })).toBeUndefined();
  const second = audio.flush({ maxBytes: 8, endOffsetMs: 3, partial: true });
  expect(second).toMatchObject({ startOffsetMs: 2, endOffsetMs: 3 });
  const third = audio.flush({ maxBytes: 8 });
  expect(audio.flush({ maxBytes: 8 })).toBeUndefined();
  const last = audio.flush({ maxBytes: 8, partial: true });
  const data = Buffer.concat([first, second, third, last].map(bytes));
  expect(samples(data)).toEqual([1, 0, 2, 0, 3, 0, 4, 0, 5, 0, 6, 0]);
  expect(audio.bufferedByteLength).toBe(0);
});

test.each([
  { channels: 1, maxBytes: 1, sizes: [2, 2, 2, 2, 2] },
  { channels: 2, maxBytes: 9, sizes: [8, 8, 4] },
  { channels: 3, maxBytes: 13, sizes: [12, 12, 6] },
])(
  "byte limits align to complete frames for $channels channels",
  ({ channels, maxBytes, sizes }) => {
    const audio = new PcmBuffer({ sampleRate: 1000, channels });
    audio.write(new Int16Array([1, 2, 3, 4, 5]), mono(1000));
    const files: Buffer[] = [];
    while (audio.bufferedByteLength)
      files.push(bytes(audio.flush({ maxBytes, partial: true })));
    expect(files.map((f) => f.length)).toEqual(sizes);
  },
);

test("byte-limited flushes skip empty intervals and retain silence inside a file", () => {
  const audio = new PcmBuffer({ sampleRate: 1000, channels: 1 });
  audio.write(new Int16Array([7]), mono(1000, 5));
  audio.write(new Int16Array([9]), mono(1000, 8));
  const first = audio.flush({ maxBytes: 4 });
  expect(first).toMatchObject({ startOffsetMs: 4, endOffsetMs: 6 });
  expect(samples(bytes(first))).toEqual([0, 7]);
  expect(audio.flush({ maxBytes: 4 })).toBeUndefined();
  const last = audio.flush({ maxBytes: 4, partial: true });
  expect(last).toMatchObject({ startOffsetMs: 8, endOffsetMs: 9 });
  expect(samples(bytes(last))).toEqual([9]);
});

/** Counts how often buffered chunks are read, however the buffer iterates them. */
function countChunkReads(audio: PcmBuffer) {
  const counter = { reads: 0 };
  const counted = (chunks: object) =>
    new Proxy(chunks, {
      get(target, key) {
        if (typeof key === "string" && /^\d+$/.test(key)) counter.reads++;
        return Reflect.get(target, key);
      },
    });
  let chunks = counted(audio["chunks"]);
  Object.defineProperty(audio, "chunks", {
    get: () => chunks,
    set: (value: object) => (chunks = counted(value)),
  });
  return counter;
}

test("waiting for a full chunk never re-reads the buffered audio", () => {
  const audio = new PcmBuffer({ sampleRate: 1000, channels: 2 });
  const counter = countChunkReads(audio);
  const cutsAt: number[] = [];
  let waitingReads = 0;
  // 20 ms frames both ways against 1 s chunks, confirmed 100 ms behind.
  for (let at = 0; at < 3200; at += 20)
    for (const channel of [0, 1]) {
      audio.write(new Int16Array(20).fill(1), mono(1000, at, channel));
      const before = counter.reads;
      const endOffsetMs = Math.max(0, at - 100);
      if (audio.flush({ maxBytes: 4000, endOffsetMs })) {
        cutsAt.push(endOffsetMs);
        // Cutting has to read the audio, so the counter does see reads.
        expect(counter.reads).toBeGreaterThan(before);
      } else waitingReads += counter.reads - before;
    }
  expect(cutsAt).toEqual([1000, 2000, 3000]);
  expect(waitingReads).toBe(0);
});

test("a stalled or empty confirmed range reads the buffered audio at most once per chunk length", () => {
  const audio = new PcmBuffer({ sampleRate: 1000, channels: 1 });
  const counter = countChunkReads(audio);
  const flush = (endOffsetMs: number) =>
    audio.flush({ maxBytes: 2000, endOffsetMs });
  // Audio buffers far past the chunk length while the confirmed offset is stuck.
  for (let at = 5500; at < 15500; at += 20) {
    audio.write(new Int16Array(20).fill(1), mono(1000, at));
    expect(flush(999)).toBeUndefined();
  }
  expect(counter.reads).toBe(0);
  // The offset then crosses 5.5 s without audio: five whole chunks to skip.
  let scans = 0;
  for (let endOffsetMs = 1000; endOffsetMs < 6000; endOffsetMs += 20) {
    const before = counter.reads;
    expect(flush(endOffsetMs)).toBeUndefined();
    if (counter.reads > before) scans++;
  }
  expect(scans).toBe(5);
  expect(flush(6000)).toMatchObject({ startOffsetMs: 5000, endOffsetMs: 6000 });
});

test("varied writes and cuts match a sample-by-sample model of the timeline", () => {
  const seen = { cuts: 0, partials: 0, waits: 0, skips: 0, silence: 0 };
  for (let seed = 1; seed <= 300; seed++) {
    let state = seed;
    // Park-Miller: the same sequence for a seed on every run.
    const random = (below: number) =>
      (state = (state * 48271) % 2147483647) % below;
    const channels = 1 + random(3);
    const frames = 1 + random(12);
    const audio = new PcmBuffer({ sampleRate: 1000, channels });
    const timeline: (number | undefined)[][] = Array.from(
      { length: channels },
      () => [],
    );
    let start = 0;
    let end = 0;
    const heard = (from: number, to: number) =>
      timeline.filter((c) => c.slice(from, to).some((v) => v !== undefined));

    const check = (cut: number, partial: boolean) => {
      while (start + frames <= cut && !heard(start, start + frames).length) {
        start += frames;
        seen.skips++;
      }
      const to = Math.min(cut, start + frames);
      const waits = to < start + frames && !partial;
      const sources = heard(start, to);
      const result = audio.flush({
        maxBytes: frames * channels * 2,
        endOffsetMs: cut,
        partial,
      });
      if (waits || !sources.length) {
        expect(result, `seed ${seed}`).toBeUndefined();
        if (waits) seen.waits++;
        else start = to;
        return;
      }
      const expected = [];
      for (let i = start; i < to; i++)
        for (const channel of timeline) expected.push(channel[i] ?? 0);
      expect(samples(bytes(result)), `seed ${seed}`).toEqual(expected);
      expect(result, `seed ${seed}`).toMatchObject({
        startOffsetMs: start,
        endOffsetMs: to,
        channels: sources.map((c) => timeline.indexOf(c)),
      });
      seen[to < start + frames ? "partials" : "cuts"]++;
      if (expected.includes(0)) seen.silence++;
      start = to;
    };

    for (let step = 0; step < 40; step++) {
      // Mostly contiguous, with overlaps, gaps and the odd long silence.
      const jump = [0, 0, 0, random(5), random(5), 60][random(6)];
      const at = random(4) ? Math.max(start, end) + jump : start + random(9);
      const data = Int16Array.from({ length: random(8) }, () => 1 + random(99));
      const channel = random(channels);
      audio.write(data, mono(1000, at, channel));
      data.forEach((value, i) => (timeline[channel][at + i] = value));
      if (data.length) end = Math.max(end, at + data.length);
      // Confirmed offsets lag, repeat and move back, but never before a cut.
      if (end >= start) check(start + random(end - start + 1), !random(8));
    }
    while (audio.bufferedByteLength) check(end, true);
  }
  for (const [event, count] of Object.entries(seen))
    expect(count, event).toBeGreaterThan(100);
});
