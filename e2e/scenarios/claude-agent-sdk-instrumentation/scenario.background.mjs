import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { wrapClaudeAgentSDK } from "braintrust";
import { runMain, runTracedScenario } from "../../helpers/provider-runtime.mjs";

delete process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS;
const sdk = await import("claude-agent-sdk-v0-latest");
const { query } =
  process.env.CLAUDE_AGENT_SDK_MODE === "wrapped"
    ? wrapClaudeAgentSDK(sdk)
    : sdk;

runMain(() =>
  runTracedScenario({
    rootName: "claude-agent-background",
    projectNameBase: "e2e-claude-agent-sdk-instrumentation",
    metadata: { scenario: "claude-agent-sdk-traces" },
    callback: async () => {
      const cwd = await mkdtemp(path.join(tmpdir(), "claude-background-"));
      // Keep the input stream open until the background task reports completion.
      const { promise: done, resolve: finishInput } = Promise.withResolvers();
      const prompt = (async function* () {
        yield {
          type: "user",
          message: {
            role: "user",
            content:
              "Use the Agent tool once to start the echo subagent. Once launched reply LAUNCHED.",
          },
        };
        await done;
      })();
      try {
        for await (const message of query({
          prompt,
          options: {
            model: "claude-haiku-4-5",
            cwd,
            systemPrompt:
              "Delegate the requested task using the Agent tool. Keep replies short.",
            settingSources: [],
            tools: ["Agent"],
            allowedTools: ["Agent"],
            agents: {
              echo: {
                description: "Background echo subagent",
                prompt: "Reply with exactly BACKGROUND_OK.",
                background: true,
                tools: [],
              },
            },
          },
        })) {
          if (
            message.type === "system" &&
            message.subtype === "task_notification"
          ) {
            finishInput();
          }
        }
      } finally {
        finishInput();
        await rm(cwd, { recursive: true, force: true });
      }
    },
  }),
);
