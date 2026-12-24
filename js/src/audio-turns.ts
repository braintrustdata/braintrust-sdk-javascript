// The queue is shared with @braintrust/audio through a global symbol, so
// that both packages keep to one time budget. Keep in step with
// integrations/audio/src/turns.ts.
type Turns = { waiting: (() => void)[]; armed: number };
const key = Symbol.for("braintrust.audio.turns");
const shared = globalThis as typeof globalThis & { [key]?: Turns };
const turns = (shared[key] ??= { waiting: [], armed: 0 });

const scheduler = () => globalThis.setImmediate ?? setTimeout;
const original = scheduler();

/**
 * Runs work one short step at a time, in turns with all other recordings, so
 * that timers and I/O are not held up. Resolves to what the work returns.
 */
export function inTurns<T>(work: Iterator<unknown, T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const step = () => {
      try {
        const { done, value } = work.next();
        if (done) resolve(value);
        else turns.waiting.push(step);
      } catch (error) {
        reject(error);
      }
    };
    turns.waiting.push(step);
    arm();
  });
}

/** Schedules the next run, replacing any earlier one that has yet to fire. */
function arm() {
  const id = ++turns.armed;
  const run = () => {
    if (id !== turns.armed) return;
    // Fixed at 4 ms. If it grew with other work, that work would queue up behind
    // the longer turns and make them longer still.
    const until = performance.now() + 4;
    try {
      do turns.waiting.shift()?.();
      while (turns.waiting.length && performance.now() < until);
    } finally {
      if (turns.waiting.length) arm();
    }
  };
  // Fake timers may have replaced the global since, or been there at first.
  for (const later of new Set([original, scheduler()])) later(run);
}
