import { describe, expect, test } from "vite-plus/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { resolveFileSnapshotPath } from "../../helpers/file-snapshot";
import {
  prepareScenarioDir,
  readInstalledPackageVersion,
  resolveScenarioDir,
  withScenarioHarness,
} from "../../helpers/scenario-harness";
import { matchSpanTreeSnapshot } from "../../helpers/span-tree";
import { findAllSpans } from "../../helpers/trace-selectors";

const originalScenarioDir = resolveScenarioDir(import.meta.url);
const scenarioDir = await prepareScenarioDir({
  scenarioDir: originalScenarioDir,
});
const TIMEOUT_MS = 240_000;
const turnNames = ["HarnessAgent.generate", "HarnessAgent.stream"] as const;

function numericMetric(
  event: { metrics?: Record<string, unknown> } | undefined,
  name: string,
): number {
  const value = event?.metrics?.[name];
  expect(value, `expected numeric ${name} metric`).toEqual(expect.any(Number));
  return value as number;
}
// The 1.0.0 Codex adapter supports suspended-turn replay against both Harness
// baselines; newer adapter releases abort the active turn during suspension.
const scenarios = await Promise.all(
  [
    {
      codexDependencyName: "ai-sdk-harness-codex-v1",
      dependencyName: "ai-sdk-harness-v1",
      variantKey: "ai-sdk-harness-v1",
    },
    {
      codexDependencyName: "ai-sdk-harness-codex-v1",
      dependencyName: "ai-sdk-harness-v1-latest",
      variantKey: "ai-sdk-harness-v1-latest",
    },
  ].map(async (scenario) => ({
    ...scenario,
    version: await readInstalledPackageVersion(
      scenarioDir,
      scenario.dependencyName,
    ),
  })),
);

type HarnessScenarioHarness = Parameters<
  Parameters<typeof withScenarioHarness>[0]
>[0];

async function runHarnessScenario(
  harness: HarnessScenarioHarness,
  mode: "wrapped" | "auto-hook",
  scenario: {
    codexDependencyName: string;
    dependencyName: string;
    variantKey: string;
  },
  extraEnv: Record<string, string> = {},
) {
  const runContext = { variantKey: scenario.variantKey, originalScenarioDir };
  const env = {
    // An ambient gateway key must not bypass the OpenAI cassette.
    AI_GATEWAY_API_KEY: "unused-harness-e2e-gateway-key",
    AI_SDK_HARNESS_CODEX_PACKAGE_NAME: scenario.codexDependencyName,
    AI_SDK_HARNESS_PACKAGE_NAME: scenario.dependencyName,
    ...extraEnv,
  };
  if (mode === "wrapped") {
    await harness.runScenarioDir({
      entry: "scenario.ts",
      env,
      runContext,
      scenarioDir,
      timeoutMs: TIMEOUT_MS,
    });
  } else {
    await harness.runNodeScenarioDir({
      entry: "scenario.mjs",
      env,
      nodeArgs: ["--import", "braintrust/hook.mjs"],
      runContext,
      scenarioDir,
      timeoutMs: TIMEOUT_MS,
    });
  }
}

// Fields that a Codex turn reports at different lifecycle points.
const omittedKeys = [
  "callId",
  "content",
  "responseMessages",
  "steps",
  "text",
  "toolCalls",
  "toolResults",
];

// HarnessAgent.experimental_steer was added in @ai-sdk/harness 1.0.78.
const steerScenarios = await Promise.all(
  [
    {
      codexDependencyName: "ai-sdk-harness-codex-v1",
      dependencyName: "ai-sdk-harness-v1-steer",
      variantKey: "ai-sdk-harness-v1-steer",
    },
    {
      codexDependencyName: "ai-sdk-harness-codex-v1",
      dependencyName: "ai-sdk-harness-v1-latest",
      variantKey: "ai-sdk-harness-v1-latest-steer",
    },
  ].map(async (scenario) => ({
    ...scenario,
    version: await readInstalledPackageVersion(
      scenarioDir,
      scenario.dependencyName,
    ),
  })),
);

describe("HarnessAgent instrumentation variants", () => {
  test(
    "preserves a turn across a real subprocess handoff",
    { timeout: TIMEOUT_MS },
    async () => {
      await withScenarioHarness(async (harness) => {
        const handoffPath = join(
          scenarioDir,
          `subprocess-handoff-${harness.testRunId}.json`,
        );
        const baseEnv = {
          BRAINTRUST_HARNESS_HANDOFF_PATH: handoffPath,
        };

        await harness.runNodeScenarioDir({
          entry: "subprocess-handoff.mjs",
          env: {
            ...baseEnv,
            BRAINTRUST_HARNESS_HANDOFF_PHASE: "suspend",
          },
          scenarioDir,
          timeoutMs: TIMEOUT_MS,
        });

        const serializedHandoff = JSON.parse(
          await readFile(handoffPath, "utf8"),
        ) as {
          continuation: {
            __braintrust_trace_context?: {
              parent?: unknown;
              sessionId?: unknown;
            };
          };
          producerPid: number;
        };
        expect(
          serializedHandoff.continuation.__braintrust_trace_context,
        ).toMatchObject({
          parent: expect.any(String),
          sessionId: "subprocess-handoff-session",
        });

        const initialEvents = harness.events();
        const initialTurn = findAllSpans(
          initialEvents,
          "HarnessAgent.generate",
        );
        expect(initialTurn).toHaveLength(1);
        expect(initialTurn[0]?.output).toMatchObject({
          text: "suspended output",
        });
        const initialEventCount = initialEvents.length;

        const resumed = await harness.runNodeScenarioDir({
          entry: "subprocess-handoff.mjs",
          env: {
            ...baseEnv,
            BRAINTRUST_HARNESS_HANDOFF_PHASE: "resume",
          },
          scenarioDir,
          timeoutMs: TIMEOUT_MS,
        });
        const processIds = JSON.parse(resumed.stdout) as {
          producerPid: number;
          resumerPid: number;
        };
        expect(processIds.producerPid).toBe(serializedHandoff.producerPid);
        expect(processIds.resumerPid).not.toBe(processIds.producerPid);

        const events = harness.events();
        const turns = findAllSpans(events, "HarnessAgent.generate");
        expect(turns).toHaveLength(1);
        expect(turns[0]?.span.id).toBe(initialTurn[0]?.span.id);
        expect(turns[0]?.span.rootId).toBe(initialTurn[0]?.span.rootId);
        expect(turns[0]?.input).toEqual({
          prompt: "Start a turn that will resume in another process.",
        });
        expect(turns[0]?.output).toMatchObject({
          text: "resumed output",
        });
        expect(turns[0]?.metrics).toMatchObject({
          completion_tokens: 3,
          prompt_tokens: 7,
          tokens: 10,
        });
        expect(turns[0]?.span.ended).toBe(true);
        expect(findAllSpans(events, "HarnessAgent.continueGenerate")).toEqual(
          [],
        );

        const resumedRows = events.slice(initialEventCount);
        expect(
          resumedRows.some(
            (event) =>
              event.isMerge &&
              event.row.id === initialTurn[0]?.row.id &&
              event.span.id === initialTurn[0]?.span.id &&
              event.span.rootId === initialTurn[0]?.span.rootId,
          ),
        ).toBe(true);
      });
    },
  );

  for (const scenario of scenarios) {
    describe(
      `@ai-sdk/harness ${scenario.version}`,
      { concurrent: false },
      () => {
        for (const mode of ["wrapped", "auto-hook"] as const) {
          test(mode, { timeout: TIMEOUT_MS }, async () => {
            await withScenarioHarness(async (harness) => {
              await runHarnessScenario(harness, mode, scenario);

              const events = harness.events();
              const turns = turnNames.flatMap((name) =>
                findAllSpans(events, name),
              );
              const turnsByName = Object.fromEntries(
                turns.map((turn) => [turn.span.name, turn]),
              );
              expect(turns).toHaveLength(2);
              expect(new Set(turns.map((turn) => turn.span.rootId)).size).toBe(
                2,
              );

              for (const turn of turns) {
                expect(turn.span.type).toBe("task");
                expect(turn.metadata).toMatchObject({
                  harnessId: "codex",
                  permissionMode: "allow-all",
                  scenario: "ai-sdk-harness-instrumentation",
                  sessionId: "shared-harness-session",
                  testRunId: harness.testRunId,
                });
                expect(turn.input).not.toHaveProperty("session");
              }
              expect(
                turnsByName["HarnessAgent.generate"]?.span.parentIds,
              ).toEqual([]);
              expect(
                turnsByName["HarnessAgent.stream"]?.span.parentIds,
              ).toEqual([]);
              expect(
                findAllSpans(events, "HarnessAgent.continueGenerate"),
              ).toEqual([]);
              expect(
                findAllSpans(events, "HarnessAgent.continueStream"),
              ).toEqual([]);
              expect(turnsByName["HarnessAgent.generate"]?.input).toEqual({
                prompt:
                  'Run the built-in bash command "touch /workspace/generate-started; sleep 5; printf GENERATE_OK" exactly once. After it finishes, reply exactly GENERATE_OK.',
              });
              expect(turnsByName["HarnessAgent.stream"]?.input).toEqual({
                messages: [
                  {
                    role: "user",
                    content:
                      'Run the built-in bash command "touch /workspace/stream-started; sleep 5; printf STREAM_OK" exactly once. After it finishes, reply exactly STREAM_OK.',
                  },
                ],
              });
              for (const turn of turns) {
                expect(turn.output).toBeDefined();
                expect(turn.metrics?.tokens).toEqual(expect.any(Number));
                expect(turn.metrics?.tokens).toBeGreaterThan(0);
              }

              expect(
                findAllSpans(events, "HarnessAgent.createSession"),
              ).toEqual([]);
              expect(findAllSpans(events, "doGenerate").length).toBeGreaterThan(
                0,
              );
              const harnessSpans = findAllSpans(events, "harness");
              expect(harnessSpans).toHaveLength(4);
              const bashSpans = findAllSpans(events, "bash");
              expect(bashSpans).toHaveLength(2);
              for (const bashSpan of bashSpans) {
                expect(bashSpan.span.type).toBe("tool");
                // A tool interrupted by suspendTurn() closes with its turn.
                expect(bashSpan.span.ended).toBe(true);
                expect(bashSpan.span.parentIds).toHaveLength(1);
                expect(bashSpan.metadata).toMatchObject({
                  toolName: "bash",
                });
              }

              const generateBashSpan = bashSpans.find((span) =>
                JSON.stringify(span.input).includes(
                  "/workspace/generate-started",
                ),
              );
              const streamBashSpan = bashSpans.find((span) =>
                JSON.stringify(span.input).includes(
                  "/workspace/stream-started",
                ),
              );
              // Newer Harness versions parse tool arguments before reporting them.
              for (const [toolSpan, command] of [
                [
                  generateBashSpan,
                  "/bin/bash -lc 'touch /workspace/generate-started; sleep 5; printf GENERATE_OK'",
                ],
                [
                  streamBashSpan,
                  "/bin/bash -lc 'touch /workspace/stream-started; sleep 5; printf STREAM_OK'",
                ],
              ] as const) {
                const input = toolSpan?.input;
                expect(
                  typeof input === "string" ? JSON.parse(input) : input,
                ).toEqual({ command });
              }
              expect(generateBashSpan?.span.rootId).toBe(
                turnsByName["HarnessAgent.generate"]?.span.rootId,
              );
              expect(generateBashSpan?.span.parentIds).toEqual([
                turnsByName["HarnessAgent.generate"]?.span.id,
              ]);
              expect(streamBashSpan?.span.rootId).toBe(
                turnsByName["HarnessAgent.stream"]?.span.rootId,
              );
              expect(streamBashSpan?.span.parentIds).toEqual([
                turnsByName["HarnessAgent.stream"]?.span.id,
              ]);
              for (const [toolSpan, initialName] of [
                [generateBashSpan, "HarnessAgent.generate"],
                [streamBashSpan, "HarnessAgent.stream"],
              ] as const) {
                expect(
                  numericMetric(turnsByName[initialName], "start"),
                ).toBeLessThanOrEqual(numericMetric(toolSpan, "start"));
                expect(numericMetric(toolSpan, "start")).toBeLessThanOrEqual(
                  numericMetric(turnsByName[initialName], "end"),
                );

                const turn = turnsByName[initialName];
                const operations = harnessSpans
                  .filter((span) => span.span.rootId === turn?.span.rootId)
                  .sort(
                    (left, right) =>
                      numericMetric(left, "start") -
                      numericMetric(right, "start"),
                  );
                expect(operations).toHaveLength(2);
                for (const operation of operations) {
                  expect(operation.span.id).toEqual(expect.any(String));
                  expect(operation.span.parentIds).toEqual([turn?.span.id]);
                  // Harness reports no end for the suspended operation.
                  expect(operation.span.ended).toBe(true);
                }
                expect(
                  numericMetric(operations[0], "start"),
                ).toBeLessThanOrEqual(numericMetric(operations[1], "start"));
                const modelSpans = findAllSpans(events, "doGenerate").filter(
                  (span) =>
                    operations.some((operation) =>
                      span.span.parentIds.includes(operation.span.id!),
                    ),
                );
                expect(modelSpans).toHaveLength(2);
                for (const modelSpan of modelSpans) {
                  expect(modelSpan.span.ended).toBe(true);
                }
                for (const operation of operations) {
                  expect(
                    modelSpans.filter((span) =>
                      span.span.parentIds.includes(operation.span.id!),
                    ),
                  ).toHaveLength(1);
                }
              }

              // Harness releases report provider-executed tool timing at
              // different lifecycle points. The focused assertions above cover
              // its ownership and root lifetime without inventing a boundary.
              const snapshotEvents = events.filter(
                (event) => event.span.name !== "bash",
              );
              await matchSpanTreeSnapshot(
                snapshotEvents,
                resolveFileSnapshotPath(
                  import.meta.url,
                  `${scenario.variantKey}-${mode}.span-tree.json`,
                ),
                {
                  normalize: {
                    // These fields can be split across either side of a
                    // suspended Codex turn. The trace hierarchy and model
                    // ordering remain stable and are snapshot-tested.
                    omittedKeys,
                  },
                },
              );
            });
          });
        }
      },
    );
  }

  for (const scenario of steerScenarios) {
    describe(
      `@ai-sdk/harness ${scenario.version} steering`,
      { concurrent: false },
      () => {
        for (const mode of ["wrapped", "auto-hook"] as const) {
          test(mode, { timeout: TIMEOUT_MS }, async () => {
            await withScenarioHarness(async (harness) => {
              await runHarnessScenario(harness, mode, scenario, {
                AI_SDK_HARNESS_SCENARIO: "steer",
              });
              const events = harness.events();
              const [turn, ...otherTurns] = findAllSpans(
                events,
                "HarnessAgent.generate",
              );
              expect(otherTurns).toHaveLength(0);
              expect(turn?.span.ended).toBe(true);
              const steers = findAllSpans(events, "HarnessAgent.steer");
              expect(steers).toHaveLength(1);
              expect(steers[0]).toMatchObject({
                input: "After the command finishes, reply exactly STEERED.",
                metadata: { sessionId: "steered-harness-session" },
              });
              expect(steers[0]?.span.type).toBe("function");
              expect(steers[0]?.span.parentIds).toEqual([turn?.span.id]);
              expect(steers[0]?.span.ended).toBe(true);
              await matchSpanTreeSnapshot(
                events.filter((event) => event.span.name !== "bash"),
                resolveFileSnapshotPath(
                  import.meta.url,
                  `${scenario.variantKey}-${mode}.span-tree.json`,
                ),
                { normalize: { omittedKeys } },
              );
            });
          });
        }
      },
    );
  }
});
