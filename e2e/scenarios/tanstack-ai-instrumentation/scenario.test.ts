import { beforeAll, describe, expect, test } from "vite-plus/test";
import { describeVariant } from "../../helpers/describe-variant";
import { resolveFileSnapshotPath } from "../../helpers/file-snapshot";
import type { CapturedLogEvent } from "../../helpers/mock-braintrust-server";
import {
  prepareScenarioDir,
  readInstalledPackageVersion,
  resolveScenarioDir,
  withScenarioHarness,
} from "../../helpers/scenario-harness";
import { matchSpanTreeSnapshot } from "../../helpers/span-tree";
import {
  findChildSpans,
  findLatestChildSpan,
  findLatestSpan,
  spanInstrumentationName,
} from "../../helpers/trace-selectors";
import { ROOT_NAME, SCENARIO_NAME } from "./scenario.impl.mjs";

const originalScenarioDir = resolveScenarioDir(import.meta.url);
const scenarioDir = await prepareScenarioDir({
  scenarioDir: originalScenarioDir,
});

const variants = await Promise.all(
  ["v0", "v0-latest", "v1", "v1-latest"].map(async (variant) => ({
    variant,
    version: await readInstalledPackageVersion(
      scenarioDir,
      `tanstack-ai-${variant}`,
    ),
  })),
);

function spanTreeEvents(events: CapturedLogEvent[]): CapturedLogEvent[] {
  const root = findLatestSpan(events, ROOT_NAME);
  const ids = new Set(root?.span.id ? [root.span.id] : []);
  // Parents are logged before their children, so one pass finds every
  // descendant of the root.
  const latest = new Map<string, CapturedLogEvent>();
  for (const event of events) {
    const { id, parentIds } = event.span;
    if (!id) continue;
    if (ids.has(id) || parentIds.some((parentId) => ids.has(parentId))) {
      ids.add(id);
      latest.set(id, event);
    }
  }
  return [...latest.values()];
}

function operationChat(events: CapturedLogEvent[], operationName: string) {
  const operation = findLatestSpan(events, operationName);
  return findLatestChildSpan(events, "chat", operation?.span.id);
}

function defineAssertions(options: {
  name: string;
  runScenario: Parameters<typeof withScenarioHarness>[0];
  snapshotName: string;
}) {
  const spanSnapshotPath = resolveFileSnapshotPath(
    import.meta.url,
    `${options.snapshotName}.span-tree.json`,
  );

  describe(options.name, () => {
    let events: CapturedLogEvent[] = [];

    beforeAll(async () => {
      await withScenarioHarness(async (harness) => {
        await options.runScenario(harness);
        events = harness.events();
      });
    });

    test("traces a streaming agent loop with a tool call", () => {
      const root = findLatestSpan(events, ROOT_NAME);
      const chat = operationChat(events, "tanstack-stream-tool-operation");
      const modelCalls = findChildSpans(events, "chatStream", chat?.span.id);
      const tool = findLatestChildSpan(events, "get_weather", chat?.span.id);

      expect(root?.row.metadata).toMatchObject({ scenario: SCENARIO_NAME });
      expect(chat?.span.type).toBe("task");
      expect(spanInstrumentationName(chat)).toBe("tanstack-ai");
      expect(chat?.input).toEqual([
        { role: "system", content: "You are terse." },
        {
          role: "user",
          content:
            "Use the get_weather tool for Paris, then answer in five words.",
        },
      ]);
      expect(chat?.output).toEqual(expect.any(String));
      expect(chat?.metrics).toMatchObject({
        prompt_tokens: expect.any(Number),
        completion_tokens: expect.any(Number),
        tokens: expect.any(Number),
      });

      expect(modelCalls).toHaveLength(2);
      const [first, second] = modelCalls;
      expect(first?.span.type).toBe("llm");
      expect(first?.row.metadata).toMatchObject({
        model: expect.stringMatching(/^gpt-5\.4-nano/),
        provider: "openai",
        tools: [
          {
            type: "function",
            function: {
              name: "get_weather",
              description: "Get the current weather for a city.",
              parameters: expect.objectContaining({ type: "object" }),
            },
          },
        ],
      });
      expect(first?.output).toMatchObject([
        {
          index: 0,
          message: {
            role: "assistant",
            tool_calls: [
              {
                type: "function",
                function: {
                  name: "get_weather",
                  arguments: expect.stringContaining("Paris"),
                },
              },
            ],
          },
        },
      ]);
      expect(first?.metrics).toMatchObject({
        prompt_tokens: expect.any(Number),
        completion_tokens: expect.any(Number),
        tokens: expect.any(Number),
        time_to_first_token: expect.any(Number),
      });
      expect(second?.output).toMatchObject([
        {
          index: 0,
          message: { role: "assistant", content: expect.any(String) },
        },
      ]);

      expect(tool?.span.type).toBe("tool");
      expect(tool?.input).toEqual({ city: expect.stringMatching(/paris/i) });
      expect(tool?.output).toMatchObject({ forecast: "sunny" });
      expect(tool?.row.metadata).toMatchObject({
        tool_call_id: expect.any(String),
      });
    });

    test("traces non-streaming text runs", () => {
      const chat = operationChat(events, "tanstack-text-operation");
      const model = findLatestChildSpan(events, "chatStream", chat?.span.id);
      expect(chat?.output).toEqual(expect.any(String));
      expect(model?.row.metadata).toMatchObject({ max_tokens: 1000 });
      expect(model?.row.metadata).not.toHaveProperty("tools");
    });

    test("traces structured output", () => {
      const chat = operationChat(events, "tanstack-structured-operation");
      expect(chat?.output).toEqual({ capital: expect.any(String) });
    });

    test("traces embeddings without vectors", () => {
      const operation = findLatestSpan(events, "tanstack-embed-operation");
      const embed = findLatestChildSpan(events, "embed", operation?.span.id);
      expect(embed?.span.type).toBe("llm");
      expect(embed?.input).toEqual({
        inputs: [
          { content: "Paris is sunny." },
          { content: "Berlin is cloudy." },
        ],
        output_dimensions: 64,
      });
      expect(embed?.output).toEqual({ count: 2 });
      expect(embed?.row.metadata).toMatchObject({
        model: expect.stringContaining("text-embedding-3-small"),
        provider: "openai",
      });
      expect(embed?.metrics).toMatchObject({
        prompt_tokens: expect.any(Number),
        tokens: expect.any(Number),
      });
      expect(embed?.metrics).not.toHaveProperty("completion_tokens");
    });

    test("does not create provider SDK spans inside chat", () => {
      const spans = spanTreeEvents(events).filter(
        (event) =>
          event.span.name !== ROOT_NAME &&
          !event.span.name?.startsWith("tanstack-"),
      );
      expect(spans.length).toBeGreaterThan(0);
      for (const span of spans) {
        expect(spanInstrumentationName(span)).toBe("tanstack-ai");
      }
    });

    test("matches the span tree snapshot", async ({ expect }) => {
      await matchSpanTreeSnapshot(spanTreeEvents(events), spanSnapshotPath, {
        snapshotExpect: expect,
      });
    });
  });
}

describe.concurrent("variants", () => {
  for (const { variant, version } of variants) {
    describeVariant(`tanstack ai ${version}`, () => {
      const env = { TANSTACK_AI_VARIANT: variant };
      const runContext = {
        originalScenarioDir,
        variantKey: `tanstack-ai-${variant}`,
      };

      defineAssertions({
        name: "wrapped instrumentation",
        // tsx resolves the TypeScript sources that some dependencies ship.
        runScenario: async ({ runNodeScenarioDir }) => {
          await runNodeScenarioDir({
            entry: "scenario.wrapped.mjs",
            env,
            runContext,
            scenarioDir,
          });
        },
        snapshotName: `tanstack-ai-${variant}-wrapped`,
      });

      defineAssertions({
        name: "auto-hook instrumentation",
        runScenario: async ({ runNodeScenarioDir }) => {
          await runNodeScenarioDir({
            entry: "scenario.mjs",
            env,
            nodeArgs: ["--import", "braintrust/hook.mjs"],
            runContext,
            scenarioDir,
          });
        },
        snapshotName: `tanstack-ai-${variant}`,
      });
    });
  }
});
