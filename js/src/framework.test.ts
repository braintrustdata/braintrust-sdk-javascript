import {
  beforeAll,
  expect,
  describe,
  test,
  beforeEach,
  afterEach,
  vi,
} from "vite-plus/test";
import { type ExperimentEvent } from "../util";
import {
  defaultErrorScoreHandler,
  defineScorer,
  Eval,
  EvalScorer,
  runEvaluator,
  _internalPrepareEvaluatorScore,
  type OneOrMoreScores,
} from "./framework";
import { _exportsForTestingOnly } from "./logger/testing";
import {
  BraintrustState,
  initLogger,
  injectTraceContext,
  TestBackgroundLogger,
  _internalWithParent,
  _internalGetGlobalState,
} from "./logger/core";
import { parseBaggage } from "./propagation";
import { configureNode } from "./node/config";
import type { ProgressReporter } from "./reporters/types";
import { InternalAbortError } from "./util";
import { getEventListeners } from "node:events";

// SDK initialization can exceed the default hook timeout on Windows CI.
beforeAll(() => {
  configureNode();
}, 30_000);

class NoopProgressReporter implements ProgressReporter {
  public start() {}
  public stop() {}
  public increment() {}
}

test("defineScorer keeps the score name and accepts sync and async callbacks", async () => {
  const callback = ({ output }: { input: string; output: string }) =>
    Number(output.length > 0);
  const scorer = defineScorer(callback);
  expect(scorer.name).toBe(callback.name);
  const score: number = await scorer({ input: "", output: "yes" });
  expect(score).toBe(1);
  const asyncScorer = defineScorer(async ({ output, expected, trace }) =>
    trace ? null : Number(output === expected),
  ) satisfies EvalScorer<string, string, string>;
  const result: Promise<number | null> = asyncScorer({
    input: "question",
    output: "answer",
    expected: "answer",
  });
  expect(await result).toBe(1);

  const evaluation = await runEvaluator(
    null,
    {
      projectName: "proj",
      evalName: "eval",
      data: [{ input: "question", expected: "answer" }],
      task: () => "answer",
      scores: [scorer],
    },
    new NoopProgressReporter(),
    undefined,
    undefined,
    true,
  );
  expect(evaluation.results[0].scores).toEqual({ callback: 1 });
});

test("a hosted scorer logs in per invocation and flushes on success and failure", async () => {
  const state = _internalGetGlobalState();
  const login = vi.spyOn(state, "login").mockResolvedValue(undefined);
  const flush = vi
    .spyOn(state.bgLogger(), "flush")
    .mockResolvedValue(undefined);
  const failure = new Error("scorer failed");
  const scorer = defineScorer(async ({ input }) => {
    await Promise.resolve();
    expect(state.currentParent.getStore()).toBe(input);
    expect(flush).not.toHaveBeenCalled();
    if (input === "second") throw failure;
    return 1;
  });
  try {
    for (const parent of ["first", "second"]) {
      const apiKey = `test-token-${parent}`;
      vi.stubEnv("BRAINTRUST_API_KEY", apiKey);
      vi.stubEnv("BRAINTRUST_TRACE_PARENT", parent);
      const result = scorer({ input: parent, output: 1 });
      if (parent === "first") {
        await expect(result).resolves.toBe(1);
      } else {
        await expect(result).rejects.toBe(failure);
      }
      expect(login).toHaveBeenCalledWith({ apiKey, forceLogin: true });
      expect(flush).toHaveBeenCalledOnce();
      expect(state.currentParent.getStore()).toBeUndefined();
      flush.mockClear();
      login.mockClear();
    }
  } finally {
    flush.mockRestore();
    login.mockRestore();
    vi.unstubAllEnvs();
  }
});

test("meta (write) is passed to task", async () => {
  const metadata = {
    bar: "baz",
    foo: "bar",
  };

  const out = await runEvaluator(
    null,
    {
      projectName: "proj",
      evalName: "eval",
      data: [{ input: 1, metadata }],
      task: async (input: number, { metadata }) => {
        metadata.foo = "barbar";
        return input * 2;
      },
      scores: [],
    },
    new NoopProgressReporter(),
    undefined,
    undefined,
    true,
  );

  // @ts-expect-error metadata is not typed if the experiment is missing
  expect(out.results[0].metadata).toEqual({
    bar: "baz",
    foo: "barbar",
  });
});

test("metadata (read/write) is passed to task", async () => {
  const metadata = {
    bar: "baz",
    foo: "bar",
  };

  let passedIn: Record<string, unknown> | null = null;

  const out = await runEvaluator(
    null,
    {
      projectName: "proj",
      evalName: "eval",
      data: [{ input: 1, metadata }],
      task: async (input: number, { metadata: m }) => {
        passedIn = { ...m };

        // modify the metadata object
        m.foo = "barbar";

        return input * 2;
      },
      scores: [],
    },
    new NoopProgressReporter(),
    undefined,
    undefined,
    true,
  );

  expect(passedIn).toEqual(metadata);

  // @ts-expect-error metadata is not typed if the experiment is missing
  expect(out.results[0].metadata).toEqual({
    bar: "baz",
    foo: "barbar",
  });
});

test("expected (read/write) is passed to task", async () => {
  const expected = {
    bar: "baz",
    foo: "bar",
  };

  let passedIn: Record<string, unknown> | null = null;

  const out = await runEvaluator(
    null,
    {
      projectName: "proj",
      evalName: "eval",
      data: [{ input: 1, expected }],
      task: async (input: number, { expected: e }) => {
        passedIn = { ...e };

        // modify the expected object
        e.foo = "barbar";

        return input * 2;
      },
      scores: [],
    },
    new NoopProgressReporter(),
    undefined,
    undefined,
    true,
  );

  expect(passedIn).toEqual({
    bar: "baz",
    foo: "bar",
  });

  // @ts-expect-error metadata is not typed if the experiment is missing
  expect(out.results[0].expected).toEqual({
    bar: "baz",
    foo: "barbar",
  });
});

test("EvalCase id and tags are passed to scorers", async () => {
  let scorerArgs: { id?: string; tags?: string[] } | undefined;

  await runEvaluator(
    null,
    {
      projectName: "proj",
      evalName: "eval",
      data: [
        {
          id: "dataset-row-id",
          input: 1,
          expected: 2,
          tags: ["dataset-tag"],
        },
      ],
      task: async (input: number) => input * 2,
      scores: [
        ({ id, tags }) => {
          scorerArgs = { id, tags };
          return 1;
        },
      ],
    },
    new NoopProgressReporter(),
    undefined,
    undefined,
    true,
  );

  expect(scorerArgs).toEqual({
    id: "dataset-row-id",
    tags: ["dataset-tag"],
  });
});

function makeTestScorer(
  name: string,
  willError?: boolean,
): EvalScorer<any, any, any, any> {
  return () => {
    if (willError) {
      throw new Error("scorer errored");
    }
    return {
      name,
      score: 1,
    };
  };
}

describe("runEvaluator", () => {
  function makeDatasetData(
    datasetId: string,
    datum: {
      input: number;
      id: string;
      _xact_id?: string;
      created?: string;
      origin?: {
        object_type:
          | "project_logs"
          | "experiment"
          | "dataset"
          | "prompt"
          | "function"
          | "prompt_session";
        object_id: string;
        id: string;
        _xact_id?: string | null;
        created?: string | null;
      };
    },
  ) {
    return {
      __braintrust_dataset_marker: true,
      id: Promise.resolve(datasetId),
      async *[Symbol.asyncIterator]() {
        yield datum;
      },
    };
  }

  test("preserves a valid inline origin", async () => {
    const origin: {
      object_type: "dataset";
      object_id: string;
      id: string;
      _xact_id: string;
      created: string;
    } = {
      object_type: "dataset",
      object_id: "00000000-0000-0000-0000-000000000001",
      id: "dataset-row-1",
      _xact_id: "100",
      created: "2026-06-01T00:00:00.000Z",
    };

    const out = await runEvaluator(
      null,
      {
        projectName: "proj",
        evalName: "eval",
        data: [{ input: 1, origin }],
        task: async (input: number) => input * 2,
        scores: [],
      },
      new NoopProgressReporter(),
      undefined,
    );

    expect(out.results[0].origin).toEqual(origin);
  });

  test("prefers dataset row origin over source origin for dataset-backed evals", async () => {
    const datasetId = "00000000-0000-0000-0000-000000000001";
    const data = makeDatasetData(datasetId, {
      input: 1,
      id: "dataset-row-1",
      _xact_id: "dataset-xact",
      created: "2026-06-02T00:00:00.000Z",
      origin: {
        object_type: "project_logs",
        object_id: "00000000-0000-0000-0000-000000000002",
        id: "source-log-row-1",
        _xact_id: "source-xact",
        created: "2026-06-01T00:00:00.000Z",
      },
    });

    const out = await runEvaluator(
      null,
      {
        projectName: "proj",
        evalName: "eval",
        data,
        task: async (input: number) => input * 2,
        scores: [],
      },
      new NoopProgressReporter(),
      undefined,
    );

    expect(out.results[0].origin).toEqual({
      object_type: "dataset",
      object_id: datasetId,
      id: "dataset-row-1",
      _xact_id: "dataset-xact",
      created: "2026-06-02T00:00:00.000Z",
    });
  });

  test("falls back to source origin when dataset row origin is incomplete", async () => {
    const datasetId = "00000000-0000-0000-0000-000000000001";
    const sourceOrigin = {
      object_type: "project_logs" as const,
      object_id: "00000000-0000-0000-0000-000000000002",
      id: "source-log-row-1",
      _xact_id: "source-xact",
      created: "2026-06-01T00:00:00.000Z",
    };
    const data = makeDatasetData(datasetId, {
      input: 1,
      id: "dataset-row-1",
      created: "2026-06-02T00:00:00.000Z",
      origin: sourceOrigin,
    });

    const out = await runEvaluator(
      null,
      {
        projectName: "proj",
        evalName: "eval",
        data,
        task: async (input: number) => input * 2,
        scores: [],
      },
      new NoopProgressReporter(),
      undefined,
    );

    expect(out.results[0].origin).toEqual(sourceOrigin);
  });

  test("reports progress with dataset row origin for dataset-backed evals", async () => {
    const datasetId = "00000000-0000-0000-0000-000000000001";
    const data = makeDatasetData(datasetId, {
      input: 1,
      id: "dataset-row-1",
      _xact_id: "dataset-xact",
      created: "2026-06-02T00:00:00.000Z",
      origin: {
        object_type: "project_logs",
        object_id: "00000000-0000-0000-0000-000000000002",
        id: "source-log-row-1",
      },
    });
    const streamEvents: unknown[] = [];

    await runEvaluator(
      null,
      {
        projectName: "proj",
        evalName: "eval",
        data,
        task: async (input: number, hooks) => {
          hooks.reportProgress({
            object_type: "progress",
            progress: 0.5,
          } as any);
          return input * 2;
        },
        scores: [],
      },
      new NoopProgressReporter(),
      (event) => streamEvents.push(event),
    );

    expect(streamEvents).toEqual([
      expect.objectContaining({
        origin: {
          object_type: "dataset",
          object_id: datasetId,
          id: "dataset-row-1",
          _xact_id: "dataset-xact",
          created: "2026-06-02T00:00:00.000Z",
        },
      }),
    ]);
  });

  test("ignores an invalid inline origin", async () => {
    const origin: {
      object_type: "dataset";
      object_id: string;
      id: string;
    } = {
      object_type: "dataset",
      object_id: "not-a-uuid",
      id: "dataset-row-1",
    };
    const task = vi.fn(async (input: number) => input * 2);

    const out = await runEvaluator(
      null,
      {
        projectName: "proj",
        evalName: "eval",
        data: [{ input: 1, origin }],
        task,
        scores: [],
      },
      new NoopProgressReporter(),
      undefined,
    );

    expect(task).toHaveBeenCalled();
    expect(out.results[0].origin).toBeUndefined();
  });

  describe("errors", () => {
    test("task errors generate no scores", async () => {
      const out = await runEvaluator(
        null,
        {
          projectName: "proj",
          evalName: "eval",
          data: [{ input: 1 }],
          task: async () => {
            throw new Error("test error");
          },
          scores: Array.from({ length: 3 }, (_, i) =>
            makeTestScorer(`scorer_${i}`),
          ),
        },
        new NoopProgressReporter(),
        undefined,
      );

      expect(
        out.results.every((r) => Object.keys(r.scores ?? {}).length === 0),
      ).toBe(true);
    });

    describe("errorScoreHandler", () => {
      describe("default function", () => {
        test("task errors generate 0 scores for all scorers", async () => {
          const out = await runEvaluator(
            null,
            {
              projectName: "proj",
              evalName: "eval",
              data: [{ input: 1 }],
              task: async () => {
                throw new Error("test error");
              },
              scores: Array.from({ length: 3 }, (_, i) =>
                makeTestScorer(`scorer_${i}`),
              ),
              errorScoreHandler: defaultErrorScoreHandler,
            },
            new NoopProgressReporter(),
            undefined,
          );

          expect(
            out.results.every(
              (r) =>
                Object.keys(r.scores ?? {}).length === 3 &&
                Object.values(r.scores ?? {}).every((v) => v === 0),
            ),
          ).toBe(true);
        });

        test("scorer errors generate 0 scores for all errored scorers", async () => {
          const out = await runEvaluator(
            null,
            {
              projectName: "proj",
              evalName: "eval",
              data: [{ input: 1 }],
              task: async () => {
                return "valid output";
              },
              scores: Array.from({ length: 3 }, (_, i) =>
                makeTestScorer(`scorer_${i}`, i === 0),
              ),
              errorScoreHandler: defaultErrorScoreHandler,
            },
            new NoopProgressReporter(),
            undefined,
          );

          expect(
            out.results.every(
              (r) =>
                Object.keys(r.scores ?? {}).length === 3 &&
                r.scores?.scorer_0 === 0 &&
                r.scores?.scorer_1 === 1 &&
                r.scores?.scorer_2 === 1,
            ),
          ).toBe(true);
        });
      });

      describe("custom function", () => {
        test("noop function generates no scores", async () => {
          const out = await runEvaluator(
            null,
            {
              projectName: "proj",
              evalName: "eval",
              data: [{ input: 1 }],
              task: async () => {
                throw new Error("test error");
              },
              scores: Array.from({ length: 3 }, (_, i) =>
                makeTestScorer(`scorer_${i}`),
              ),
              errorScoreHandler: () => undefined,
            },
            new NoopProgressReporter(),
            undefined,
          );

          expect(
            out.results.every((r) => Object.keys(r.scores ?? {}).length === 0),
          ).toBe(true);
        });

        test("function can generate arbitrary scores", async () => {
          const out = await runEvaluator(
            null,
            {
              projectName: "proj",
              evalName: "eval",
              data: [{ input: 1 }],
              task: async () => {
                throw new Error("test error");
              },
              scores: Array.from({ length: 3 }, (_, i) =>
                makeTestScorer(`scorer_${i}`),
              ),
              errorScoreHandler: () => ({ error_score: 1 }),
            },
            new NoopProgressReporter(),
            undefined,
          );

          expect(
            out.results.every(
              (r) =>
                Object.keys(r.scores ?? {}).length === 1 &&
                r.scores?.error_score === 1,
            ),
          ).toBe(true);
        });
      });
    });
  });

  test("re-throws unhandled queue worker errors", async () => {
    await expect(
      runEvaluator(
        null,
        {
          projectName: "proj",
          evalName: "eval",
          data: [{ input: 1 }],
          task: async () => {
            throw new Error("task error");
          },
          scores: [makeTestScorer("scorer_0")],
          errorScoreHandler: () => {
            throw new Error("errorScoreHandler crashed");
          },
        },
        new NoopProgressReporter(),
        undefined,
        undefined,
        true,
      ),
    ).rejects.toThrow("Encountered 1 unhandled task errors");
  });

  describe("aborts", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.clearAllTimers();
      vi.useRealTimers();
    });

    // Records the outcome of a run as soon as it settles, so tests can assert
    // what state the eval had left behind at the moment it rejected.
    function track(run: Promise<unknown>, taskCompletions: Set<number>) {
      const outcome: {
        settled: boolean;
        error?: unknown;
        completionsAtSettle?: Set<number>;
      } = { settled: false };
      const done = run.then(
        () => {
          outcome.settled = true;
          outcome.completionsAtSettle = new Set(taskCompletions);
        },
        (error) => {
          outcome.settled = true;
          outcome.error = error;
          outcome.completionsAtSettle = new Set(taskCompletions);
        },
      );
      return { outcome, done };
    }

    function sleep(ms: number, signal?: AbortSignal) {
      return new Promise<void>((resolve) => {
        const timeoutId = setTimeout(resolve, ms);
        signal?.addEventListener("abort", () => {
          clearTimeout(timeoutId);
          resolve();
        });
      });
    }

    const tenRows = Array.from({ length: 10 }, (_, i) => ({
      input: i,
      expected: i * 2,
    }));

    describe.each([
      {
        name: "timeout",
        message: "Evaluator timed out",
        setup: () => ({
          options: { timeout: 10 },
          cancel: async () => {
            await vi.advanceTimersByTimeAsync(10);
          },
        }),
      },
      {
        name: "abort signal",
        message: "Evaluator aborted",
        setup: () => {
          const controller = new AbortController();
          return {
            options: { signal: controller.signal },
            cancel: async () => {
              await vi.advanceTimersByTimeAsync(10);
              controller.abort();
            },
          };
        },
      },
    ])("on $name", ({ message, setup }) => {
      test("skips unstarted trials and waits for in-flight tasks before rejecting", async () => {
        const { options, cancel } = setup();
        const taskStarts = new Set<number>();
        const taskCompletions = new Set<number>();
        const sawAbort = new Map<number, boolean>();

        const { outcome, done } = track(
          runEvaluator(
            null,
            {
              projectName: "proj",
              evalName: "eval",
              data: tenRows,
              task: async (input: number, { signal }) => {
                taskStarts.add(input);
                if (input > 2) {
                  await sleep(1_000, signal);
                }
                sawAbort.set(input, signal!.aborted);
                taskCompletions.add(input);
                return input * 2;
              },
              scores: [],
              maxConcurrency: 1,
              ...options,
            },
            new NoopProgressReporter(),
            undefined,
          ),
          taskCompletions,
        );

        await cancel();
        await done;

        expect(outcome.error).toEqual(new InternalAbortError(message));
        // The in-flight task observed the abort and finished before the rejection.
        expect(outcome.completionsAtSettle).toEqual(new Set([0, 1, 2, 3]));
        expect(sawAbort.get(2)).toBe(false);
        expect(sawAbort.get(3)).toBe(true);

        await vi.advanceTimersByTimeAsync(2_000);

        // No trial that was still queued at abort time ever starts.
        expect(taskStarts).toEqual(new Set([0, 1, 2, 3]));
        expect(vi.getTimerCount()).toBe(0);
      });

      test("waits for in-flight tasks that ignore the signal", async () => {
        const { options, cancel } = setup();
        const taskCompletions = new Set<number>();

        const { outcome, done } = track(
          runEvaluator(
            null,
            {
              projectName: "proj",
              evalName: "eval",
              data: tenRows,
              task: async (input: number) => {
                if (input > 2) {
                  await sleep(100);
                }
                taskCompletions.add(input);
                return input * 2;
              },
              scores: [],
              maxConcurrency: 1,
              ...options,
            },
            new NoopProgressReporter(),
            undefined,
          ),
          taskCompletions,
        );

        await cancel();
        await vi.advanceTimersByTimeAsync(80);
        expect(outcome.settled).toBe(false);

        await vi.advanceTimersByTimeAsync(20);
        await done;

        expect(outcome.error).toEqual(new InternalAbortError(message));
        expect(outcome.completionsAtSettle).toEqual(new Set([0, 1, 2, 3]));
        expect(vi.getTimerCount()).toBe(0);
      });

      test("rejects with the abort reason when an in-flight task throws because of the abort", async () => {
        const { options, cancel } = setup();

        const { outcome, done } = track(
          runEvaluator(
            null,
            {
              projectName: "proj",
              evalName: "eval",
              data: [{ input: 1 }],
              task: async (_input: number, { signal }) => {
                await sleep(1_000, signal);
                throw new Error("task saw the abort");
              },
              scores: [],
              ...options,
            },
            new NoopProgressReporter(),
            undefined,
          ),
          new Set(),
        );

        await cancel();
        await done;

        expect(outcome.error).toBeInstanceOf(InternalAbortError);
        expect(outcome.error).toEqual(new InternalAbortError(message));
      });

      test("keeps the abort reason first when there are other unhandled errors", async () => {
        const { options, cancel } = setup();

        const { outcome, done } = track(
          runEvaluator(
            null,
            {
              projectName: "proj",
              evalName: "eval",
              data: [{ input: 1 }],
              task: async (_input: number, { signal }) => {
                await sleep(1_000, signal);
                throw new Error("task saw the abort");
              },
              scores: [makeTestScorer("scorer_0")],
              errorScoreHandler: () => {
                throw new Error("errorScoreHandler crashed");
              },
              ...options,
            },
            new NoopProgressReporter(),
            undefined,
          ),
          new Set(),
        );

        await cancel();
        await done;

        expect(outcome.error).toBeInstanceOf(AggregateError);
        const { errors } = outcome.error as AggregateError;
        expect(errors).toEqual([
          new InternalAbortError(message),
          new Error("errorScoreHandler crashed"),
        ]);
      });

      test("waits for a pending data iterator before rejecting", async () => {
        const { options, cancel } = setup();
        const taskInputs: number[] = [];
        let iteratorClosed = false;

        async function* data() {
          try {
            yield { input: 0 };
            await sleep(100);
            yield { input: 1 };
          } finally {
            iteratorClosed = true;
          }
        }

        const { outcome, done } = track(
          runEvaluator(
            null,
            {
              projectName: "proj",
              evalName: "eval",
              data: data(),
              task: async (input: number) => {
                taskInputs.push(input);
                return input;
              },
              scores: [],
              ...options,
            },
            new NoopProgressReporter(),
            undefined,
          ),
          new Set(),
        );

        await cancel();
        await vi.advanceTimersByTimeAsync(80);
        expect(outcome.settled).toBe(false);
        expect(iteratorClosed).toBe(false);

        await vi.advanceTimersByTimeAsync(20);
        await done;

        expect(outcome.error).toEqual(new InternalAbortError(message));
        expect(iteratorClosed).toBe(true);
        // The row yielded after the abort is never scheduled.
        expect(taskInputs).toEqual([0]);
        expect(vi.getTimerCount()).toBe(0);
      });
    });

    test("rejects without running any task when the signal is already aborted", async () => {
      const controller = new AbortController();
      controller.abort();
      const task = vi.fn(async (input: number) => input);
      let dataRead = false;

      async function* data() {
        dataRead = true;
        yield { input: 1 };
      }

      await expect(
        runEvaluator(
          null,
          {
            projectName: "proj",
            evalName: "eval",
            data: data(),
            task,
            scores: [],
            signal: controller.signal,
            timeout: 5_000,
          },
          new NoopProgressReporter(),
          undefined,
        ),
      ).rejects.toThrow(new InternalAbortError("Evaluator aborted"));

      expect(task).not.toHaveBeenCalled();
      expect(dataRead).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });

    test("waits for active trials and drops queued trials when the data iterator fails", async () => {
      const error = new Error("dataset page failed");
      const taskCompletions = new Set<number>();
      const taskInputs: number[] = [];
      let taskSignal: AbortSignal | undefined;

      async function* data() {
        yield { input: 0 };
        yield { input: 1 };
        await sleep(10);
        throw error;
      }

      const { outcome, done } = track(
        runEvaluator(
          null,
          {
            projectName: "proj",
            evalName: "eval",
            data: data(),
            task: async (input: number, { signal }) => {
              taskSignal = signal;
              taskInputs.push(input);
              await sleep(100);
              taskCompletions.add(input);
              return input;
            },
            scores: [],
            maxConcurrency: 1,
            timeout: 50,
          },
          new NoopProgressReporter(),
          undefined,
        ),
        taskCompletions,
      );

      await vi.advanceTimersByTimeAsync(10);
      expect(taskInputs).toEqual([0]);
      expect(taskSignal?.reason).toBe(error);
      expect(outcome.settled).toBe(false);

      await vi.advanceTimersByTimeAsync(60);
      expect(taskSignal?.reason).toBe(error);
      expect(outcome.settled).toBe(false);

      await vi.advanceTimersByTimeAsync(30);
      await done;
      expect(outcome.error).toBe(error);
      expect(outcome.completionsAtSettle).toEqual(new Set([0]));
      expect(taskInputs).toEqual([0]);
    });

    test("times out immediately with a timeout of 0", async () => {
      const task = vi.fn(async (input: number) => input);

      await expect(
        runEvaluator(
          null,
          {
            projectName: "proj",
            evalName: "eval",
            data: tenRows,
            task,
            scores: [],
            timeout: 0,
          },
          new NoopProgressReporter(),
          undefined,
        ),
      ).rejects.toThrow(new InternalAbortError("Evaluator timed out"));

      expect(task).not.toHaveBeenCalled();
    });

    test("runEvaluator works with no timeout or abort signal", async () => {
      const signals: AbortSignal[] = [];
      const run = runEvaluator(
        null,
        {
          projectName: "proj",
          evalName: "eval",
          data: [{ input: 1, expected: 2 }],
          task: async (input: number, { signal }) => {
            signals.push(signal!);
            await new Promise((r) => setTimeout(r, 100));
            return input * 2;
          },
          scores: [],
        },
        new NoopProgressReporter(),
        undefined,
      );

      await vi.advanceTimersByTimeAsync(100);
      const result = await run;
      expect(result.results.map((r) => r.output)).toEqual([2]);
      expect(signals).toHaveLength(1);
      expect(signals[0].aborted).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });

    test.each([
      { outcome: "success", failTask: false },
      { outcome: "failure", failTask: true },
    ])(
      "runEvaluator cleans up cancellation resources after $outcome",
      async ({ failTask }) => {
        const controller = new AbortController();

        const run = runEvaluator(
          null,
          {
            projectName: "proj",
            evalName: "eval",
            data: [{ input: 1, expected: 2 }],
            task: async (input: number) => {
              if (failTask) {
                throw new Error("task error");
              }
              return input * 2;
            },
            scores: [makeTestScorer("scorer_0")],
            errorScoreHandler: () => {
              throw new Error("errorScoreHandler crashed");
            },
            timeout: 5_000,
            signal: controller.signal,
          },
          new NoopProgressReporter(),
          undefined,
        );

        if (failTask) {
          await expect(run).rejects.toThrow(
            "Encountered 1 unhandled task errors",
          );
        } else {
          await run;
        }

        expect(vi.getTimerCount()).toBe(0);
        expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
      },
    );

    test("runEvaluator cleans up cancellation resources after an abort", async () => {
      const controller = new AbortController();
      const removeEventListener = vi.spyOn(
        controller.signal,
        "removeEventListener",
      );

      const run = expect(
        runEvaluator(
          null,
          {
            projectName: "proj",
            evalName: "eval",
            data: [{ input: 1 }],
            task: async (_input: number, { signal }) => sleep(1_000, signal),
            scores: [],
            timeout: 5_000,
            signal: controller.signal,
          },
          new NoopProgressReporter(),
          undefined,
        ),
      ).rejects.toThrow(new InternalAbortError("Evaluator aborted"));

      await vi.advanceTimersByTimeAsync(10);
      controller.abort();
      await run;

      expect(vi.getTimerCount()).toBe(0);
      expect(removeEventListener).toHaveBeenCalledWith(
        "abort",
        expect.any(Function),
      );
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    });
  });
});

test("trialIndex is passed to task", async () => {
  const trialIndices: number[] = [];

  const { results } = await runEvaluator(
    null,
    {
      projectName: "proj",
      evalName: "eval",
      data: [{ input: 1, expected: 2 }],
      task: async (input: number, { trialIndex }) => {
        trialIndices.push(trialIndex);
        return input * 2;
      },
      scores: [],
      trialCount: 3,
    },
    new NoopProgressReporter(),
    undefined,
    undefined,
    true,
  );

  // Should have 3 results (one for each trial)
  expect(results).toHaveLength(3);

  // Should have captured 3 trial indices
  expect(trialIndices).toHaveLength(3);
  expect(trialIndices.sort()).toEqual([0, 1, 2]);

  // All results should be correct
  results.forEach((result) => {
    expect(result.input).toBe(1);
    expect("expected" in result ? result.expected : undefined).toBe(2);
    expect(result.output).toBe(2);
    expect(result.error).toBeUndefined();
  });
});

describe.each([false, true])(
  "trial upsert IDs with parent context: %s",
  (useParent) => {
    test.each(
      ["eval-row", undefined, ""].flatMap((upsertId) =>
        [
          { trialCount: 1, rowTrialCount: undefined },
          { trialCount: 3, rowTrialCount: undefined },
          { trialCount: 1, rowTrialCount: 3 },
          { trialCount: 3, rowTrialCount: 1 },
        ].map((counts) => ({ upsertId, ...counts })),
      ),
    )(
      "preserves separate trial rows across reruns: %j",
      async ({ upsertId, trialCount, rowTrialCount }) => {
        await _exportsForTestingOnly.simulateLoginForTests();
        const memoryLogger = _exportsForTestingOnly.useTestBackgroundLogger();
        const experiment =
          _exportsForTestingOnly.initTestExperiment("trial-upsert");
        const parent = await experiment.export();
        const count = rowTrialCount ?? trialCount;
        let previousIds: string[] = [];

        for (const input of [1, 2]) {
          await _internalWithParent(parent, () =>
            runEvaluator(
              useParent ? null : experiment,
              {
                projectName: "proj",
                evalName: "trial-upsert",
                state: experiment.loggingState,
                data: [
                  { input, upsert_id: upsertId, trialCount: rowTrialCount },
                ],
                task: (value, { trialIndex }) => value * 10 + trialIndex,
                scores: [],
                trialCount,
                summarizeScores: false,
              },
              new NoopProgressReporter(),
              undefined,
              undefined,
              true,
            ),
          );

          await memoryLogger.flush();
          const spans = (await memoryLogger.drain()).filter(
            (log): log is ExperimentEvent =>
              "experiment_id" in log && "span_id" in log,
          );
          const roots = spans
            .filter((span) => !span.span_parents?.length)
            .sort((a, b) => Number(a.output) - Number(b.output));
          expect(roots).toHaveLength(count);
          expect(spans).toHaveLength(count * 2);
          for (const [trialIndex, root] of roots.entries()) {
            expect(root.output).toBe(input * 10 + trialIndex);
            const children = spans.filter(
              (span) => span.span_parents?.[0] === root.span_id,
            );
            expect(children).toHaveLength(1);
            expect(children[0].output).toEqual(root.output);
          }

          const ids = roots.map((root) => root.id);
          expect(new Set(ids).size).toBe(count);
          if (upsertId) {
            expect(ids).toEqual(
              [
                upsertId,
                "0a452074-8534-5d0a-a418-8dc075187dd6",
                "1df30387-03bd-5d6a-a651-d80f0b576e6e",
              ].slice(0, count),
            );
            if (previousIds.length) {
              expect(ids).toEqual(previousIds);
            }
          } else {
            expect(ids.some((id) => previousIds.includes(id))).toBe(false);
          }
          previousIds = ids;
        }
      },
    );
  },
);

test("trialIndex with multiple inputs", async () => {
  const trialData: Array<{ input: number; trialIndex: number }> = [];

  const { results } = await runEvaluator(
    null,
    {
      projectName: "proj",
      evalName: "eval",
      data: [
        { input: 1, expected: 2 },
        { input: 2, expected: 4 },
      ],
      task: async (input: number, { trialIndex }) => {
        trialData.push({ input, trialIndex });
        return input * 2;
      },
      scores: [],
      trialCount: 2,
    },
    new NoopProgressReporter(),
    undefined,
    undefined,
    true,
  );

  // Should have 4 results total (2 inputs × 2 trials)
  expect(results).toHaveLength(4);
  expect(trialData).toHaveLength(4);

  // Group by input to verify trial indices
  const input1Trials = trialData
    .filter((d) => d.input === 1)
    .map((d) => d.trialIndex)
    .sort();
  const input2Trials = trialData
    .filter((d) => d.input === 2)
    .map((d) => d.trialIndex)
    .sort();

  // Each input should have been run with trial indices 0 and 1
  expect(input1Trials).toEqual([0, 1]);
  expect(input2Trials).toEqual([0, 1]);
});

test("per-input trialCount overrides global trialCount", async () => {
  const trialData: Array<{ input: number; trialIndex: number }> = [];

  const { results } = await runEvaluator(
    null,
    {
      projectName: "proj",
      evalName: "eval",
      data: [
        { input: 1, expected: 2 },
        { input: 2, expected: 4, trialCount: 5 },
        { input: 3, expected: 6, trialCount: 1 },
      ],
      task: async (input: number, { trialIndex }) => {
        trialData.push({ input, trialIndex });
        return input * 2;
      },
      scores: [],
      trialCount: 2,
    },
    new NoopProgressReporter(),
    undefined,
    undefined,
    true,
  );

  expect(results).toHaveLength(8);
  expect(trialData).toHaveLength(8);

  const input1Trials = trialData
    .filter((d) => d.input === 1)
    .map((d) => d.trialIndex)
    .sort();
  expect(input1Trials).toEqual([0, 1]);

  const input2Trials = trialData
    .filter((d) => d.input === 2)
    .map((d) => d.trialIndex)
    .sort();
  expect(input2Trials).toEqual([0, 1, 2, 3, 4]);

  const input3Trials = trialData
    .filter((d) => d.input === 3)
    .map((d) => d.trialIndex)
    .sort();
  expect(input3Trials).toEqual([0]);
});

test("per-input trialCount works without global trialCount", async () => {
  const trialData: Array<{ input: number; trialIndex: number }> = [];

  const { results } = await runEvaluator(
    null,
    {
      projectName: "proj",
      evalName: "eval",
      data: [
        { input: 1, expected: 2 },
        { input: 2, expected: 4, trialCount: 3 },
      ],
      task: async (input: number, { trialIndex }) => {
        trialData.push({ input, trialIndex });
        return input * 2;
      },
      scores: [],
    },
    new NoopProgressReporter(),
    undefined,
    undefined,
    true,
  );

  expect(results).toHaveLength(4);
  expect(trialData).toHaveLength(4);

  const input1Trials = trialData
    .filter((d) => d.input === 1)
    .map((d) => d.trialIndex)
    .sort();
  expect(input1Trials).toEqual([0]);

  const input2Trials = trialData
    .filter((d) => d.input === 2)
    .map((d) => d.trialIndex)
    .sort();
  expect(input2Trials).toEqual([0, 1, 2]);
});

test("Eval with noSendLogs: true runs locally without creating experiment", async () => {
  const memoryLogger = _exportsForTestingOnly.useTestBackgroundLogger();

  const result = await Eval(
    "test-no-logs",
    {
      data: () => [
        { input: "hello", expected: "hello world" },
        { input: "test", expected: "test world" },
      ],
      task: (input) => input + " world",
      scores: [
        (args) => ({
          name: "exact_match",
          score: args.output === args.expected ? 1 : 0,
        }),
        () => ({ name: "simple_scorer", score: 0.8 }),
      ],
    },
    { noSendLogs: true, returnResults: true },
  );

  // Verify it returns results
  expect(result.results).toHaveLength(2);
  expect(result.results[0].input).toBe("hello");
  expect(result.results[0].output).toBe("hello world");
  expect(result.results[0].scores?.exact_match).toBe(1);
  expect(result.results[0].scores?.simple_scorer).toBe(0.8);

  expect(result.results[1].input).toBe("test");
  expect(result.results[1].output).toBe("test world");
  expect(result.results[1].scores?.exact_match).toBe(1);
  expect(result.results[1].scores?.simple_scorer).toBe(0.8);

  // Verify it builds a local summary (no experimentUrl means local run)
  expect(result.summary.projectName).toBe("test-no-logs");
  expect(result.summary.experimentUrl).toBeUndefined();
  expect(result.summary.scores.exact_match.score).toBe(1);
  expect(result.summary.scores.simple_scorer.score).toBe(0.8);

  // Most importantly: verify that no logs were sent
  await memoryLogger.flush();
  expect(await memoryLogger.drain()).toHaveLength(0);
});

test("Eval with returnResults: false produces empty results but valid summary", async () => {
  const result = await Eval(
    "test-no-results-project",
    {
      data: [
        { input: "hello", expected: "hello world" },
        { input: "test", expected: "test world" },
        { input: "foo", expected: "foo bar" },
      ],
      task: (input) => input + " world",
      scores: [
        (args) => ({
          name: "exact_match",
          score: args.output === args.expected ? 1 : 0,
        }),
        () => ({ name: "length_score", score: 0.75 }),
        () => ({ name: "quality_score", score: 0.9 }),
      ],
    },
    { noSendLogs: true, returnResults: false },
  );

  // Verify that results array is empty (memory not retained)
  expect(result.results).toHaveLength(0);

  // Verify that summary still has accurate aggregate scores
  expect(result.summary.projectName).toBe("test-no-results-project");
  expect(result.summary.experimentUrl).toBeUndefined();

  // exact_match: 2 out of 3 match = 2/3 ≈ 0.6667
  expect(result.summary.scores.exact_match.score).toBeCloseTo(2 / 3, 4);

  // length_score: always 0.75, so average is 0.75
  expect(result.summary.scores.length_score.score).toBe(0.75);

  // quality_score: always 0.9, so average is 0.9
  expect(result.summary.scores.quality_score.score).toBe(0.9);
});

test("Eval with returnResults: true collects all results", async () => {
  const result = await Eval(
    "test-with-results-project",
    {
      data: [
        { input: "hello", expected: "hello world" },
        { input: "test", expected: "test world" },
      ],
      task: (input) => input + " world",
      scores: [
        (args) => ({
          name: "exact_match",
          score: args.output === args.expected ? 1 : 0,
        }),
      ],
    },
    { noSendLogs: true, returnResults: true },
  );

  // Verify that results are collected
  expect(result.results).toHaveLength(2);
  expect(result.results[0].input).toBe("hello");
  expect(result.results[0].output).toBe("hello world");
  expect(result.results[0].scores?.exact_match).toBe(1);
  expect(result.results[1].input).toBe("test");
  expect(result.results[1].output).toBe("test world");
  expect(result.results[1].scores?.exact_match).toBe(1);

  // Summary should also be correct
  expect(result.summary.scores.exact_match.score).toBe(1);
});

test("runEvaluator forwards baseExperimentId to summary", async () => {
  await _exportsForTestingOnly.simulateLoginForTests();
  const experiment = _exportsForTestingOnly.initTestExperiment(
    "js-base-experiment-id",
    "proj",
  );
  const expectedSummary = {
    projectName: "proj",
    experimentName: "js-base-experiment-id",
    projectId: "proj",
    experimentId: "js-base-experiment-id",
    scores: {},
    metrics: {},
  };
  const summarize = vi
    .spyOn(experiment, "summarize")
    .mockResolvedValue(expectedSummary);

  const result = await runEvaluator(
    experiment,
    {
      projectName: "proj",
      evalName: "js-base-experiment-id",
      data: [{ input: "hello", expected: "hello" }],
      task: (input) => input,
      scores: [],
      baseExperimentId: "base-exp-id",
    },
    new NoopProgressReporter(),
    undefined,
    undefined,
    true,
  );

  expect(result.summary).toBe(expectedSummary);
  expect(summarize).toHaveBeenCalledWith({
    summarizeScores: undefined,
    comparisonExperimentId: "base-exp-id",
  });
});

test("runEvaluator forwards persisted baseExperimentName id to summary", async () => {
  await _exportsForTestingOnly.simulateLoginForTests();
  const experiment = _exportsForTestingOnly.initTestExperiment(
    "js-base-experiment-name",
    "proj",
    { base_exp_id: "resolved-base-exp-id" },
  );
  const expectedSummary = {
    projectName: "proj",
    experimentName: "js-base-experiment-name",
    projectId: "proj",
    experimentId: "js-base-experiment-name",
    scores: {},
    metrics: {},
  };
  const summarize = vi
    .spyOn(experiment, "summarize")
    .mockResolvedValue(expectedSummary);

  const result = await runEvaluator(
    experiment,
    {
      projectName: "proj",
      evalName: "js-base-experiment-name",
      data: [{ input: "hello", expected: "hello" }],
      task: (input) => input,
      scores: [],
      baseExperimentName: "base-exp",
    },
    new NoopProgressReporter(),
    undefined,
    undefined,
    true,
  );

  expect(result.summary).toBe(expectedSummary);
  expect(summarize).toHaveBeenCalledWith({
    summarizeScores: undefined,
    comparisonExperimentId: "resolved-base-exp-id",
  });
});

test("tags can be appended and logged to root span", async () => {
  await _exportsForTestingOnly.simulateLoginForTests();
  const memoryLogger = _exportsForTestingOnly.useTestBackgroundLogger();
  const experiment =
    _exportsForTestingOnly.initTestExperiment("js-tags-append");

  const initialTags = ["cookies n cream"];
  const appendedTags = ["chocolate", "vanilla", "strawberry"];
  const expectedTags = [
    "cookies n cream",
    "chocolate",
    "vanilla",
    "strawberry",
  ];

  const result = await runEvaluator(
    experiment,
    {
      projectName: "proj",
      evalName: "js-tags-append",
      data: [{ input: "hello", expected: "hello world", tags: initialTags }],
      task: (input, hooks) => {
        for (const t of appendedTags) hooks.tags!.push(t);
        return input;
      },
      scores: [() => ({ name: "simple_scorer", score: 0.8 })],
      summarizeScores: false,
    },
    new NoopProgressReporter(),
    undefined,
    undefined,
    true,
  );
  expect(result.results[0].tags).toEqual(expectedTags);

  await memoryLogger.flush();
  const logs = await memoryLogger.drain();
  const rootSpans = logs.filter((l: any) => !l["span_parents"]);
  expect(rootSpans).toHaveLength(1);
  expect((rootSpans[0] as any).tags).toEqual(expectedTags);
});

test.each([
  {
    title: "undefined list returns undefined for tags",
    providedTags: undefined,
    expectedTags: undefined,
  },
  {
    title: "empty list returns undefined for tags",
    providedTags: [],
    expectedTags: undefined,
  },
  {
    title: "tags can be set to a list",
    providedTags: ["chocolate", "vanilla", "strawberry"],
    expectedTags: ["chocolate", "vanilla", "strawberry"],
  },
])("$title", async ({ providedTags, expectedTags }) => {
  await _exportsForTestingOnly.simulateLoginForTests();
  const memoryLogger = _exportsForTestingOnly.useTestBackgroundLogger();
  const experiment = _exportsForTestingOnly.initTestExperiment("js-tags-list");

  const result = await runEvaluator(
    experiment,
    {
      projectName: "proj",
      evalName: "js-tags-list",
      data: [{ input: "hello", expected: "hello world" }],
      task: (input, hooks) => {
        hooks.tags = providedTags;
        return input;
      },
      scores: [() => ({ name: "simple_scorer", score: 0.8 })],
      summarizeScores: false,
    },
    new NoopProgressReporter(),
    undefined,
    undefined,
    true,
  );
  expect(result.results[0].tags).toEqual(expectedTags);

  await memoryLogger.flush();
  const logs = await memoryLogger.drain();
  const rootSpans = logs.filter((l: any) => !l["span_parents"]);
  expect(rootSpans).toHaveLength(1);
  expect((rootSpans[0] as any).tags).toEqual(expectedTags);
});

test("tags are persisted with a failing scorer", async () => {
  await _exportsForTestingOnly.simulateLoginForTests();
  const memoryLogger = _exportsForTestingOnly.useTestBackgroundLogger();
  const experiment = _exportsForTestingOnly.initTestExperiment("js-tags-list");

  const expectedTags = ["chocolate", "vanilla", "strawberry"];

  const result = await runEvaluator(
    experiment,
    {
      projectName: "proj",
      evalName: "js-tags-list",
      data: [{ input: "hello", expected: "hello world" }],
      task: (input, hooks) => {
        hooks.tags = expectedTags;
        return input;
      },
      scores: [
        () => ({ name: "simple_scorer", score: 0.8 }),
        () => {
          throw new Error("test error");
        },
      ],
      summarizeScores: false,
    },
    new NoopProgressReporter(),
    undefined,
    undefined,
    true,
  );
  expect(result.results[0].tags).toEqual(expectedTags);

  await memoryLogger.flush();
  const logs = await memoryLogger.drain();
  const rootSpans = logs.filter((l: any) => !l["span_parents"]);
  expect(rootSpans).toHaveLength(1);
  expect((rootSpans[0] as any).tags).toEqual(expectedTags);
});

test("tags remain empty when not set", async () => {
  await _exportsForTestingOnly.simulateLoginForTests();
  const memoryLogger = _exportsForTestingOnly.useTestBackgroundLogger();
  const experiment =
    _exportsForTestingOnly.initTestExperiment("js-tags-append");

  const result = await runEvaluator(
    experiment,
    {
      projectName: "proj",
      evalName: "js-tags-append",
      data: [{ input: "hello", expected: "hello world" }],
      task: (input, hooks) => {
        return input;
      },
      scores: [() => ({ name: "simple_scorer", score: 0.8 })],
      summarizeScores: false,
    },
    new NoopProgressReporter(),
    undefined,
    undefined,
    true,
  );
  expect(result.results[0].tags).toEqual(undefined);

  await memoryLogger.flush();
  const logs = await memoryLogger.drain();
  const rootSpans = logs.filter((l: any) => !l["span_parents"]);
  expect(rootSpans).toHaveLength(1);
  expect((rootSpans[0] as any).tags).toEqual(undefined);
});

test("scorer spans have purpose='scorer' attribute", async () => {
  await _exportsForTestingOnly.simulateLoginForTests();
  const memoryLogger = _exportsForTestingOnly.useTestBackgroundLogger();
  const experiment =
    _exportsForTestingOnly.initTestExperiment("js-scorer-purpose");

  const result = await runEvaluator(
    experiment,
    {
      projectName: "test-scorer-purpose",
      evalName: "scorer-purpose-eval",
      summarizeScores: false,
      data: [{ input: "hello", expected: "hello" }],
      task: async (input: string) => input,
      scores: [
        (args: { output: string; expected?: string }) => ({
          name: "simple_scorer",
          score: args.output === args.expected ? 1 : 0,
        }),
      ],
    },
    new NoopProgressReporter(),
    undefined,
    undefined,
    true,
  );

  expect(result.results).toHaveLength(1);
  expect(result.results[0].scores?.simple_scorer).toBe(1);

  await memoryLogger.flush();
  const logs = await memoryLogger.drain();

  // Find scorer spans (type="score")
  const scorerSpans = logs.filter(
    (l: any) => l["span_attributes"]?.["type"] === "score",
  );
  expect(scorerSpans).toHaveLength(1);

  // Verify the scorer span has purpose='scorer'
  expect((scorerSpans[0] as any).span_attributes.purpose).toBe("scorer");

  // Verify that non-scorer spans (task, eval) do NOT have purpose='scorer'
  const nonScorerSpans = logs.filter(
    (l: any) => l["span_attributes"]?.["type"] !== "score",
  );
  expect(nonScorerSpans.length).toBeGreaterThan(0);
  for (const span of nonScorerSpans) {
    expect((span as any).span_attributes?.purpose).not.toBe("scorer");
  }

  _exportsForTestingOnly.clearTestBackgroundLogger();
  _exportsForTestingOnly.simulateLogoutForTests();
});

// ========== framework2 metadata tests ==========
import { z } from "zod/v3";
import { projects, CodePrompt } from "./framework2";

describe("framework2 metadata support", () => {
  describe("CodeFunction metadata", () => {
    test("tool stores metadata correctly", () => {
      const project = projects.create({ name: "test-project" });
      const metadata = { version: "1.0", author: "test" };

      const tool = project.tools.create({
        handler: (x: number) => x * 2,
        name: "test-tool",
        parameters: z.object({ x: z.number() }),
        metadata,
      });

      expect(tool.metadata).toEqual(metadata);
      expect(tool.name).toBe("test-tool");
      expect(tool.slug).toBe("test-tool");
    });

    test("tool works without metadata", () => {
      const project = projects.create({ name: "test-project" });

      const tool = project.tools.create({
        handler: (x: number) => x * 2,
        name: "test-tool",
        parameters: z.object({ x: z.number() }),
      });

      expect(tool.metadata).toBeUndefined();
    });

    test("tool stores tags correctly", () => {
      const project = projects.create({ name: "test-project" });
      const tags = ["ci", "sdk"];

      const tool = project.tools.create({
        handler: (x: number) => x * 2,
        name: "test-tool",
        parameters: z.object({ x: z.number() }),
        tags,
      });

      expect(tool.tags).toEqual(tags);
    });

    test("tool works without tags", () => {
      const project = projects.create({ name: "test-project" });

      const tool = project.tools.create({
        handler: (x: number) => x * 2,
        name: "test-tool",
        parameters: z.object({ x: z.number() }),
      });

      expect(tool.tags).toBeUndefined();
    });

    test("classifier registers as a code function", () => {
      const project = projects.create({ name: "test-project" });

      const classifier = project.classifiers.create({
        handler: ({ output }: { output: string }) => ({
          name: "category",
          id: output,
        }),
        name: "test-classifier",
        parameters: z.object({
          output: z.string(),
        }),
      });

      expect(classifier.type).toBe("classifier");
      expect(classifier.name).toBe("test-classifier");
      expect(classifier.slug).toBe("test-classifier");
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((project as any)._publishableCodeFunctions).toEqual([classifier]);
    });

    test("lazy classifier registration uses the functions registry", () => {
      const previousLazyLoad = globalThis._lazy_load;
      const previousEvals = globalThis._evals;
      globalThis._lazy_load = true;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      globalThis._evals = {
        evaluators: [],
        functions: [],
        parameters: [],
        prompts: [],
        reporters: [],
      } as any;

      try {
        const project = projects.create({ name: "test-project" });

        const classifier = project.classifiers.create({
          handler: ({ output }: { output: string }) => ({
            name: "category",
            id: output,
          }),
          name: "test-classifier",
          parameters: z.object({
            output: z.string(),
          }),
        });

        expect(globalThis._evals.functions).toEqual([classifier]);
        expect(globalThis._evals.functions[0].type).toBe("classifier");
      } finally {
        globalThis._lazy_load = previousLazyLoad;
        globalThis._evals = previousEvals;
      }
    });
  });

  describe("CodePrompt metadata", () => {
    test("prompt stores metadata correctly", () => {
      const project = projects.create({ name: "test-project" });
      const metadata = { category: "greeting", priority: "high" };

      project.prompts.create({
        name: "test-prompt",
        prompt: "Hello {{name}}",
        model: "gpt-4",
        metadata,
      });

      // The metadata is stored on the CodePrompt in _publishablePrompts
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const prompts = (project as any)._publishablePrompts;
      expect(prompts).toHaveLength(1);
      expect(prompts[0].metadata).toEqual(metadata);
    });

    test("prompt works without metadata", () => {
      const project = projects.create({ name: "test-project" });

      project.prompts.create({
        name: "test-prompt",
        prompt: "Hello {{name}}",
        model: "gpt-4",
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const prompts = (project as any)._publishablePrompts;
      expect(prompts).toHaveLength(1);
      expect(prompts[0].metadata).toBeUndefined();
    });

    test("toFunctionDefinition includes metadata when present", async () => {
      const project = projects.create({ name: "test-project" });
      const metadata = { version: "2.0", tag: "production" };

      const codePrompt = new CodePrompt(
        project,
        {
          prompt: { type: "completion", content: "Hello {{name}}" },
          options: { model: "gpt-4" },
        },
        [],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        {
          name: "test-prompt",
          slug: "test-prompt",
          metadata,
        } as any,
      );

      const mockProjectMap = {
        resolve: vi.fn().mockResolvedValue("project-123"),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any;

      const funcDef = await codePrompt.toFunctionDefinition(mockProjectMap);

      expect(funcDef.metadata).toEqual(metadata);
      expect(funcDef.name).toBe("test-prompt");
      expect(funcDef.project_id).toBe("project-123");
    });

    test("toFunctionDefinition excludes metadata when undefined", async () => {
      const project = projects.create({ name: "test-project" });

      const codePrompt = new CodePrompt(
        project,
        {
          prompt: { type: "completion", content: "Hello {{name}}" },
          options: { model: "gpt-4" },
        },
        [],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        { name: "test-prompt", slug: "test-prompt" } as any,
      );

      const mockProjectMap = {
        resolve: vi.fn().mockResolvedValue("project-123"),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any;

      const funcDef = await codePrompt.toFunctionDefinition(mockProjectMap);

      expect(funcDef.metadata).toBeUndefined();
    });

    test("toFunctionDefinition includes environments for single environment", async () => {
      const project = projects.create({ name: "test-project" });

      const codePrompt = new CodePrompt(
        project,
        {
          prompt: { type: "completion", content: "Hello {{name}}" },
          options: { model: "gpt-4" },
        },
        [],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        {
          name: "test-prompt",
          slug: "test-prompt",
          environments: ["production"],
        } as any,
      );

      const mockProjectMap = {
        resolve: vi.fn().mockResolvedValue("project-123"),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any;

      const funcDef = await codePrompt.toFunctionDefinition(mockProjectMap);

      expect(funcDef.environments).toEqual([{ slug: "production" }]);
    });

    test("toFunctionDefinition includes environments for multiple environments", async () => {
      const project = projects.create({ name: "test-project" });

      const codePrompt = new CodePrompt(
        project,
        {
          prompt: { type: "completion", content: "Hello {{name}}" },
          options: { model: "gpt-4" },
        },
        [],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        {
          name: "test-prompt",
          slug: "test-prompt",
          environments: ["staging", "production"],
        } as any,
      );

      const mockProjectMap = {
        resolve: vi.fn().mockResolvedValue("project-123"),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any;

      const funcDef = await codePrompt.toFunctionDefinition(mockProjectMap);

      expect(funcDef.environments).toEqual([
        { slug: "staging" },
        { slug: "production" },
      ]);
    });

    test("toFunctionDefinition excludes environments when undefined", async () => {
      const project = projects.create({ name: "test-project" });

      const codePrompt = new CodePrompt(
        project,
        {
          prompt: { type: "completion", content: "Hello {{name}}" },
          options: { model: "gpt-4" },
        },
        [],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        { name: "test-prompt", slug: "test-prompt" } as any,
      );

      const mockProjectMap = {
        resolve: vi.fn().mockResolvedValue("project-123"),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any;

      const funcDef = await codePrompt.toFunctionDefinition(mockProjectMap);

      expect(funcDef.environments).toBeUndefined();
    });
  });

  describe("CodePrompt tags", () => {
    test("prompt stores tags correctly", () => {
      const project = projects.create({ name: "test-project" });
      const tags = ["ci", "production"];

      project.prompts.create({
        name: "test-prompt",
        prompt: "Hello {{name}}",
        model: "gpt-4",
        tags,
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const prompts = (project as any)._publishablePrompts;
      expect(prompts).toHaveLength(1);
      expect(prompts[0].tags).toEqual(tags);
    });

    test("toFunctionDefinition includes tags when present", async () => {
      const project = projects.create({ name: "test-project" });
      const tags = ["ci", "production"];

      const codePrompt = new CodePrompt(
        project,
        {
          prompt: { type: "completion", content: "Hello {{name}}" },
          options: { model: "gpt-4" },
        },
        [],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        { name: "test-prompt", slug: "test-prompt", tags } as any,
      );

      const mockProjectMap = {
        resolve: vi.fn().mockResolvedValue("project-123"),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any;

      const funcDef = await codePrompt.toFunctionDefinition(mockProjectMap);

      expect(funcDef.tags).toEqual(tags);
      expect(funcDef.name).toBe("test-prompt");
      expect(funcDef.project_id).toBe("project-123");
    });

    test("toFunctionDefinition excludes tags when undefined", async () => {
      const project = projects.create({ name: "test-project" });

      const codePrompt = new CodePrompt(
        project,
        {
          prompt: { type: "completion", content: "Hello {{name}}" },
          options: { model: "gpt-4" },
        },
        [],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        { name: "test-prompt", slug: "test-prompt" } as any,
      );

      const mockProjectMap = {
        resolve: vi.fn().mockResolvedValue("project-123"),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any;

      const funcDef = await codePrompt.toFunctionDefinition(mockProjectMap);

      expect(funcDef.tags).toBeUndefined();
    });
  });

  describe("CodeParameters defaults", () => {
    test("toFunctionDefinition initializes data with schema defaults", async () => {
      const project = projects.create({ name: "test-project" });
      project.parameters.create({
        name: "test-parameters",
        schema: {
          title: z.string().default("default-title"),
          numSamples: z.number().default(10),
          enabled: z.boolean().default(true),
          tags: z.array(z.string()).default(["default-tag"]),
          config: z
            .object({
              retryCount: z.number(),
              strategy: z.string(),
            })
            .default({
              retryCount: 3,
              strategy: "balanced",
            }),
          datasetName: z.string(),
          main: {
            type: "prompt",
            default: {
              messages: [{ role: "user", content: "{{input}}" }],
              model: "gpt-4",
            },
          },
          model: {
            type: "model",
            default: "gpt-5-mini",
          },
        },
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const parameters = (project as any)._publishableParameters;
      expect(parameters).toHaveLength(1);

      const mockProjectMap = {
        resolve: vi.fn().mockResolvedValue("project-123"),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any;

      const funcDef = await parameters[0].toFunctionDefinition(mockProjectMap);

      expect(funcDef.function_data.type).toBe("parameters");
      expect(funcDef.function_data.data).toMatchObject({
        title: "default-title",
        numSamples: 10,
        enabled: true,
        tags: ["default-tag"],
        config: {
          retryCount: 3,
          strategy: "balanced",
        },
        main: {
          prompt: {
            type: "chat",
            messages: [{ role: "user", content: "{{input}}" }],
          },
          options: {
            model: "gpt-4",
          },
        },
        model: "gpt-5-mini",
      });
      expect(funcDef.function_data.__schema.properties.model).toMatchObject({
        type: "string",
        "x-bt-type": "model",
        default: "gpt-5-mini",
      });
      expect(funcDef.function_data.data).not.toHaveProperty("datasetName");
    });

    test("toFunctionDefinition does not initialize data when schema has no defaults", async () => {
      const project = projects.create({ name: "test-project" });
      project.parameters.create({
        name: "test-parameters-no-defaults",
        schema: {
          title: z.string(),
          numSamples: z.number(),
          enabled: z.boolean(),
          tags: z.array(z.string()),
          config: z.object({
            retryCount: z.number(),
            strategy: z.string(),
          }),
          main: {
            type: "prompt",
          },
          model: {
            type: "model",
          },
        },
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const parameters = (project as any)._publishableParameters;
      expect(parameters).toHaveLength(1);

      const mockProjectMap = {
        resolve: vi.fn().mockResolvedValue("project-123"),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any;

      const funcDef = await parameters[0].toFunctionDefinition(mockProjectMap);

      expect(funcDef.function_data.type).toBe("parameters");
      expect(funcDef.function_data.data).toEqual({});
      expect(funcDef.function_data.data).not.toHaveProperty("title");
      expect(funcDef.function_data.data).not.toHaveProperty("numSamples");
      expect(funcDef.function_data.data).not.toHaveProperty("enabled");
      expect(funcDef.function_data.data).not.toHaveProperty("tags");
      expect(funcDef.function_data.data).not.toHaveProperty("config");
      expect(funcDef.function_data.data).not.toHaveProperty("main");
      expect(funcDef.function_data.data).not.toHaveProperty("model");
    });
  });

  describe("Scorer metadata", () => {
    test("code scorer stores metadata correctly", () => {
      const project = projects.create({ name: "test-project" });
      const metadata = { type: "accuracy", version: "1.0" };

      project.scorers.create({
        handler: ({
          output,
          expected,
        }: {
          output: string;
          expected?: string;
        }) => (output === expected ? 1 : 0),
        name: "test-scorer",
        parameters: z.object({
          output: z.string(),
          expected: z.string().optional(),
        }),
        metadata,
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const scorers = (project as any)._publishableCodeFunctions;
      expect(scorers).toHaveLength(1);
      expect(scorers[0].metadata).toEqual(metadata);
    });

    test("code scorer stores tags correctly", () => {
      const project = projects.create({ name: "test-project" });
      const tags = ["accuracy", "ci"];

      project.scorers.create({
        handler: ({
          output,
          expected,
        }: {
          output: string;
          expected?: string;
        }) => (output === expected ? 1 : 0),
        name: "test-scorer",
        parameters: z.object({
          output: z.string(),
          expected: z.string().optional(),
        }),
        tags,
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const scorers = (project as any)._publishableCodeFunctions;
      expect(scorers).toHaveLength(1);
      expect(scorers[0].tags).toEqual(tags);
    });

    test("LLM scorer prompt stores metadata correctly", () => {
      const project = projects.create({ name: "test-project" });
      const metadata = { type: "llm_classifier", version: "2.0" };

      project.scorers.create({
        name: "llm-scorer",
        prompt: "Is this correct?",
        model: "gpt-4",
        useCot: true,
        choiceScores: { yes: 1.0, no: 0.0 },
        metadata,
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const prompts = (project as any)._publishablePrompts;
      expect(prompts).toHaveLength(1);
      expect(prompts[0].metadata).toEqual(metadata);
    });

    test("LLM scorer prompt stores tags correctly", () => {
      const project = projects.create({ name: "test-project" });
      const tags = ["classification", "production"];

      project.scorers.create({
        name: "llm-scorer",
        prompt: "Is this correct?",
        model: "gpt-4",
        useCot: true,
        choiceScores: { yes: 1.0, no: 0.0 },
        tags,
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const prompts = (project as any)._publishablePrompts;
      expect(prompts).toHaveLength(1);
      expect(prompts[0].tags).toEqual(tags);
    });

    test("code scorer works without tags", () => {
      const project = projects.create({ name: "test-project" });

      project.scorers.create({
        handler: ({
          output,
          expected,
        }: {
          output: string;
          expected?: string;
        }) => (output === expected ? 1 : 0),
        name: "test-scorer",
        parameters: z.object({
          output: z.string(),
          expected: z.string().optional(),
        }),
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const scorers = (project as any)._publishableCodeFunctions;
      expect(scorers).toHaveLength(1);
      expect(scorers[0].tags).toBeUndefined();
    });

    test("LLM scorer (chat) stores templateFormat in promptData", () => {
      const project = projects.create({ name: "test-project" });

      project.scorers.create({
        name: "nunjucks-scorer",
        messages: [{ role: "user", content: "Grade: {{ output }}" }],
        model: "gpt-4o",
        useCot: true,
        choiceScores: { pass: 1, fail: 0 },
        templateFormat: "nunjucks",
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const prompts = (project as any)._publishablePrompts;
      expect(prompts).toHaveLength(1);
      // template_format must be present on the stored PromptData, which is
      // spread directly into the API payload by toFunctionDefinition().
      expect(prompts[0].prompt.template_format).toBe("nunjucks");
    });

    test("LLM scorer (completion) stores templateFormat in promptData", () => {
      const project = projects.create({ name: "test-project" });

      project.scorers.create({
        name: "none-format-scorer",
        prompt: "Grade the output.",
        model: "gpt-4o",
        useCot: false,
        choiceScores: { pass: 1, fail: 0 },
        templateFormat: "none",
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const prompts = (project as any)._publishablePrompts;
      expect(prompts).toHaveLength(1);
      expect(prompts[0].prompt.template_format).toBe("none");
    });

    test("LLM scorer without templateFormat leaves template_format absent", () => {
      const project = projects.create({ name: "test-project" });

      project.scorers.create({
        name: "default-format-scorer",
        prompt: "Is this correct?",
        model: "gpt-4o",
        useCot: false,
        choiceScores: { yes: 1, no: 0 },
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const prompts = (project as any)._publishablePrompts;
      expect(prompts).toHaveLength(1);
      // No templateFormat passed → field must be absent so the API applies its
      // own default rather than receiving an explicit undefined.
      expect(prompts[0].prompt.template_format).toBeUndefined();
    });
  });

  describe("Project with messages", () => {
    test("prompt with messages stores metadata correctly", () => {
      const project = projects.create({ name: "test-project" });
      const metadata = { template: "chat", version: "1.0" };

      project.prompts.create({
        name: "chat-prompt",
        messages: [
          { role: "system", content: "You are a helpful assistant" },
          { role: "user", content: "Hello {{name}}" },
        ],
        model: "gpt-4",
        metadata,
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const prompts = (project as any)._publishablePrompts;
      expect(prompts).toHaveLength(1);
      expect(prompts[0].metadata).toEqual(metadata);
    });

    test("prompt with templateFormat stores it at top level", () => {
      const project = projects.create({ name: "test-project" });

      const prompt = project.prompts.create({
        name: "nunjucks-prompt",
        messages: [
          { role: "user", content: "Hello {% if name %}{{name}}{% endif %}" },
        ],
        model: "gpt-4",
        templateFormat: "nunjucks",
      });

      // Check that template_format is stored at the top level of prompt data
      expect(prompt.templateFormat).toBe("nunjucks");

      // Verify it requires the addon to render
      expect(() => prompt.build({ name: "World" })).toThrow(
        "Nunjucks templating requires @braintrust/template-nunjucks. Install and import it to enable templateFormat: 'nunjucks'.",
      );
    });
  });
});

test("Eval with enableCache: false does not use span cache", async () => {
  await _exportsForTestingOnly.simulateLoginForTests();
  const state = new BraintrustState({
    apiKey: "test-api-key",
    appUrl: "https://example.com",
  });

  const startSpy = vi.spyOn(state.spanCache, "start");
  const stopSpy = vi.spyOn(state.spanCache, "stop");

  await Eval(
    "test-enable-cache-false",
    {
      data: [{ input: 1, expected: 2 }],
      task: (input) => input * 2,
      scores: [],
      state,
    },
    { noSendLogs: true, enableCache: false },
  );

  expect(startSpy).not.toHaveBeenCalled();
  expect(stopSpy).not.toHaveBeenCalled();
});

test("Eval with enableCache: true (default) uses span cache", async () => {
  await _exportsForTestingOnly.simulateLoginForTests();
  const state = new BraintrustState({
    apiKey: "test-api-key",
    appUrl: "https://example.com",
  });

  const startSpy = vi.spyOn(state.spanCache, "start");
  const stopSpy = vi.spyOn(state.spanCache, "stop");

  await Eval(
    "test-enable-cache-true",
    {
      data: [{ input: 1, expected: 2 }],
      task: (input) => input * 2,
      scores: [],
      state,
    },
    { noSendLogs: true }, // enableCache defaults to true
  );

  expect(startSpy).toHaveBeenCalled();
  expect(stopSpy).toHaveBeenCalled();
});

test("Eval with parent flushes evaluator state, not global state", async () => {
  await _exportsForTestingOnly.simulateLoginForTests();

  _exportsForTestingOnly.useTestBackgroundLogger();

  const evaluatorState = new BraintrustState({
    apiKey: "test-api-key",
    appUrl: "https://example.com",
  });
  const evaluatorMemoryLogger = new TestBackgroundLogger();
  evaluatorState.setOverrideBgLogger(evaluatorMemoryLogger);

  const logger = initLogger({ projectName: "test", projectId: "pid" });
  const span = logger.startSpan({ name: "parent-span" });
  const parentStr = await span.export();
  span.end();

  const evaluatorFlushSpy = vi.spyOn(evaluatorMemoryLogger, "flush");

  await Eval(
    "test-parent-flush",
    {
      data: [{ input: 1, expected: 2 }],
      task: (input) => input * 2,
      scores: [],
      state: evaluatorState,
    },
    { parent: parentStr },
  );

  expect(evaluatorFlushSpy).toHaveBeenCalled();

  _exportsForTestingOnly.clearTestBackgroundLogger();
  _exportsForTestingOnly.simulateLogoutForTests();
});

// Regression: the experiment id resolves asynchronously (POST
// /api/experiment/register), but `Span.inject` reads it synchronously to build
// the `braintrust.parent` baggage entry. If Eval starts tasks before the id
// lands, the first task propagates trace identity with no destination and the
// receiving process silently starts a fresh local trace.
test("Eval resolves the experiment id before tasks run so injected context is routable", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  vi.spyOn(state, "login").mockResolvedValue(state as never);
  vi.spyOn(_exportsForTestingOnly.isomorph, "getRepoInfo").mockResolvedValue(
    undefined,
  );
  vi.spyOn(
    _exportsForTestingOnly.isomorph,
    "getPastNAncestors",
  ).mockResolvedValue([]);
  vi.spyOn(state.appConn(), "post_json").mockResolvedValue({
    project: { id: "project-id", name: "test-inject-project" },
    experiment: {
      id: "experiment-id",
      project_id: "project-id",
      name: "test-inject-experiment",
      public: false,
    },
  });
  _exportsForTestingOnly.useTestBackgroundLogger();

  const carriers: Record<string, string>[] = [];

  await Eval(
    "test-inject-project",
    {
      data: [{ input: 1 }, { input: 2 }],
      task: (input: number) => {
        carriers.push(injectTraceContext());
        return input * 2;
      },
      scores: [],
      state,
      // Keep the run hermetic: score summarization is a separate server round trip.
      summarizeScores: false,
    },
    { returnResults: false },
  );

  expect(carriers).toHaveLength(2);
  for (const carrier of carriers) {
    expect(carrier["traceparent"]).toBeDefined();
    // The first task must carry the parent, not just the later ones.
    expect(parseBaggage(carrier["baggage"])["braintrust.parent"]).toBe(
      "experiment_id:experiment-id",
    );
  }

  _exportsForTestingOnly.clearTestBackgroundLogger();
  _exportsForTestingOnly.simulateLogoutForTests();
  vi.restoreAllMocks();
});

test("classifier-only evaluator populates classifications field", async () => {
  const result = await Eval(
    "test-classifier-only",
    {
      data: [{ input: "hello", expected: "greeting" }],
      task: (input) => input,
      classifiers: [
        () => ({
          name: "category",
          id: "greeting",
          label: "Greeting",
          metadata: { source: "unit-test" },
        }),
      ],
    },
    { noSendLogs: true, returnResults: true },
  );

  expect(result.results).toHaveLength(1);
  const r = result.results[0];
  expect(r.scores).toEqual({});
  expect(r.classifications?.category).toEqual([
    {
      id: "greeting",
      label: "Greeting",
      metadata: { source: "unit-test" },
    },
  ]);
});

test("scorer-only evaluator populates scores field", async () => {
  const result = await Eval(
    "test-scorer-only",
    {
      data: [{ input: "hello", expected: "hello" }],
      task: (input) => input,
      scores: [
        (args) => ({
          name: "exact_match",
          score: args.output === args.expected ? 1 : 0,
        }),
      ],
    },
    { noSendLogs: true, returnResults: true },
  );

  expect(result.results).toHaveLength(1);
  expect(result.results[0].scores?.exact_match).toBe(1);
  expect(result.results[0].classifications).toBeUndefined();
});

test("single score objects use the same names as numeric returns", async () => {
  const result = await Eval(
    "test-nameless-scores",
    {
      data: [{ input: "hello" }],
      task: (input) => input,
      scores: [
        function accuracy() {
          return { score: 0.8 };
        },
        async function relevance() {
          return { score: 1, metadata: { reason: "relevant" } };
        },
        () => ({ score: 0 }),
        () => ({ name: "explicit", score: 0.5 }),
      ],
    },
    { noSendLogs: true, returnResults: true },
  );

  expect(result.results[0].scores).toEqual({
    accuracy: 0.8,
    relevance: 1,
    scorer_2: 0,
    explicit: 0.5,
  });
});

describe("scorer result normalization", () => {
  test.each([0, 0.8, null])(
    "defaults the name and preserves fields for %s",
    (score) => {
      const value = Object.freeze({ score, metadata: { reason: "test" } });
      expect(_internalPrepareEvaluatorScore(value, "accuracy")).toEqual({
        results: [{ ...value, name: "accuracy" }],
        output: { score },
        metadata: value.metadata,
        scores: { accuracy: score },
      });
      expect(value).not.toHaveProperty("name");
    },
  );

  test.each(["explicit", ""])("preserves an explicit name %j", (name) => {
    expect(
      _internalPrepareEvaluatorScore({ name, score: 1 }, "fallback").scores,
    ).toEqual({ [name]: 1 });
  });

  test("keeps named arrays and numeric returns working", () => {
    expect(_internalPrepareEvaluatorScore(0.8, "accuracy").scores).toEqual({
      accuracy: 0.8,
    });
    expect(_internalPrepareEvaluatorScore(null, "accuracy")).toEqual({
      results: null,
    });
    expect(
      _internalPrepareEvaluatorScore(
        [
          { name: "accuracy", score: 0.8 },
          { name: "relevance", score: 1 },
        ],
        "fallback",
      ).scores,
    ).toEqual({ accuracy: 0.8, relevance: 1 });
  });

  test("requires names in arrays at typecheck and runtime", () => {
    // @ts-expect-error A single-element array still requires a named score.
    const unnamed: OneOrMoreScores = [{ score: 1 }];
    const mixed: OneOrMoreScores = [
      { name: "accuracy", score: 1 },
      // @ts-expect-error Every entry in a mixed array must have a name.
      { score: 0.5 },
    ];
    for (const value of [unnamed, mixed]) {
      expect(() => _internalPrepareEvaluatorScore(value, "fallback")).toThrow(
        "each score must have a name",
      );
    }
  });

  test("rejects duplicate array names", () => {
    expect(() =>
      _internalPrepareEvaluatorScore(
        [
          { name: "accuracy", score: 1 },
          { name: "accuracy", score: 0.5 },
        ],
        "fallback",
      ),
    ).toThrow("Duplicate score name 'accuracy'");
  });
});

test("multiple classifiers returning the same name append items correctly", async () => {
  const result = await Eval(
    "test-classifier-append",
    {
      data: [{ input: "hello" }],
      task: (input) => input,
      classifiers: [
        () => [
          { name: "category", id: "greeting", label: "Greeting" },
          { name: "category", id: "informal", label: "Informal" },
        ],
      ],
    },
    { noSendLogs: true, returnResults: true },
  );

  expect(result.results).toHaveLength(1);
  expect(result.results[0].classifications?.category).toHaveLength(2);
  expect(result.results[0].classifications?.category[0]).toEqual({
    id: "greeting",
    label: "Greeting",
  });
  expect(result.results[0].classifications?.category[1]).toEqual({
    id: "informal",
    label: "Informal",
  });
});

test("mixed evaluator populates both scores and classifications", async () => {
  const result = await Eval(
    "test-score-and-classify",
    {
      data: [{ input: "hello", expected: "hello" }],
      task: (input) => input,
      scores: [
        (args) => ({
          name: "exact_match",
          score: args.output === args.expected ? 1 : 0,
        }),
      ],
      classifiers: [
        () => ({ name: "category", id: "greeting", label: "Greeting" }),
      ],
    },
    { noSendLogs: true, returnResults: true },
  );

  expect(result.results).toHaveLength(1);
  expect(result.results[0].scores?.exact_match).toBe(1);
  expect(result.results[0].classifications?.category).toEqual([
    { id: "greeting", label: "Greeting" },
  ]);
});
