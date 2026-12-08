import { describe, expect, test } from "vite-plus/test";
import { findAllSpans, findChildSpans } from "../../helpers/trace-selectors";
import { describeVariant } from "../../helpers/describe-variant";
import {
  prepareScenarioDir,
  readInstalledPackageVersion,
  resolveScenarioDir,
  withScenarioHarness,
} from "../../helpers/scenario-harness";
import { defineClaudeAgentSDKInstrumentationAssertions } from "./assertions";

const originalScenarioDir = resolveScenarioDir(import.meta.url);
const scenarioDir = await prepareScenarioDir({
  scenarioDir: originalScenarioDir,
});
const TIMEOUT_MS = 300_000;
const claudeAgentSDKScenarios = await Promise.all(
  [
    {
      autoEntry: "scenario.mjs",
      dependencyName: "claude-agent-sdk-v0",
      snapshotName: "claude-agent-sdk-v0",
      wrapperEntry: "scenario.ts",
    },
    {
      autoEntry: "scenario.mjs",
      dependencyName: "claude-agent-sdk-v0-latest",
      snapshotName: "claude-agent-sdk-v0-latest",
      wrapperEntry: "scenario.ts",
    },
  ].map(async (scenario) => {
    return {
      ...scenario,
      expectTaskLifecycleDetails: true,
      version: await readInstalledPackageVersion(
        scenarioDir,
        scenario.dependencyName,
      ),
    };
  }),
);

describe.concurrent("wrapped instrumentation", () => {
  for (const scenario of claudeAgentSDKScenarios) {
    describeVariant(`claude agent sdk ${scenario.version}`, () => {
      defineClaudeAgentSDKInstrumentationAssertions({
        assertLocalToolHandlerParenting: true,
        expectTaskLifecycleDetails: scenario.expectTaskLifecycleDetails,
        name: "scenario",
        runScenario: ({ runScenarioDir }) =>
          runScenarioDir({
            entry: scenario.wrapperEntry,
            env: { CLAUDE_AGENT_SDK_PACKAGE_NAME: scenario.dependencyName },
            runContext: {
              variantKey: scenario.snapshotName,
              originalScenarioDir,
            },
            scenarioDir,
            timeoutMs: TIMEOUT_MS,
          }),
        snapshotName: `${scenario.snapshotName}-wrapped`,
        testFileUrl: import.meta.url,
        timeoutMs: TIMEOUT_MS,
      });
    });
  }
});

describe.concurrent("auto-hook instrumentation", () => {
  for (const scenario of claudeAgentSDKScenarios) {
    describeVariant(`claude agent sdk ${scenario.version}`, () => {
      defineClaudeAgentSDKInstrumentationAssertions({
        assertLocalToolHandlerParenting: true,
        expectTaskLifecycleDetails: scenario.expectTaskLifecycleDetails,
        name: "scenario",
        runScenario: ({ runNodeScenarioDir }) =>
          runNodeScenarioDir({
            entry: scenario.autoEntry,
            env: { CLAUDE_AGENT_SDK_PACKAGE_NAME: scenario.dependencyName },
            nodeArgs: ["--import", "braintrust/hook.mjs"],
            runContext: {
              variantKey: scenario.snapshotName,
              originalScenarioDir,
            },
            scenarioDir,
            timeoutMs: TIMEOUT_MS,
          }),
        snapshotName: `${scenario.snapshotName}-auto-hook`,
        testFileUrl: import.meta.url,
        timeoutMs: TIMEOUT_MS,
      });
    });
  }
});

describeVariant("latest SDK background subagent", () => {
  for (const mode of ["wrapped", "auto-hook"] as const) {
    test(mode, { timeout: TIMEOUT_MS }, async () => {
      await withScenarioHarness(async (harness) => {
        await harness.runNodeScenarioDir({
          entry: "scenario.background.mjs",
          env: { CLAUDE_AGENT_SDK_MODE: mode },
          nodeArgs:
            mode === "auto-hook" ? ["--import", "braintrust/hook.mjs"] : [],
          runContext: {
            originalScenarioDir,
            variantKey: "claude-agent-sdk-v0-latest",
            cassette: { variantKey: "claude-agent-sdk-v0-latest-background" },
          },
          scenarioDir,
          timeoutMs: TIMEOUT_MS,
        });
        const events = harness.events();
        const [tool] = findAllSpans(events, "tool: Agent");
        expect(tool?.span.ended).toBe(true);
        expect(tool.output).toMatchObject({
          status: "async_launched",
          isAsync: true,
        });
        const { description } = tool.input as { description: string };
        const tasks = findChildSpans(
          events,
          `Agent: ${description}`,
          tool.span.id,
        );
        expect(tasks).toHaveLength(1);
        expect(tasks[0]).toMatchObject({
          span: { type: "task", ended: true },
          output: { summary: "BACKGROUND_OK" },
          row: { metadata: { "claude_agent_sdk.task_status": "completed" } },
        });
      });
    });
  }
});
