import { z } from "zod";
import {
  runOperation,
  runTracedScenario,
} from "../../helpers/provider-runtime.mjs";

export const ROOT_NAME = "tanstack-ai-instrumentation-root";
export const SCENARIO_NAME = "tanstack-ai-instrumentation";

const MODEL = "gpt-5.4-nano-2026-03-17";
const EMBEDDING_MODEL = "text-embedding-3-small";

export async function runTanStackAIInstrumentationScenario({ ai, openai }) {
  const adapter = openai.openaiText(MODEL);
  const weather = ai
    .toolDefinition({
      name: "get_weather",
      description: "Get the current weather for a city.",
      inputSchema: z.object({ city: z.string() }),
    })
    .server(async ({ city }) => ({ city, forecast: "sunny", celsius: 21 }));

  await runTracedScenario({
    callback: async () => {
      await runOperation(
        "tanstack-stream-tool-operation",
        "stream",
        async () => {
          const stream = ai.chat({
            adapter,
            threadId: "tanstack-stream-tool",
            systemPrompts: ["You are terse."],
            messages: [
              {
                role: "user",
                content:
                  "Use the get_weather tool for Paris, then answer in five words.",
              },
            ],
            tools: [weather],
          });
          let text = "";
          for await (const chunk of stream) {
            if (chunk.type === "TEXT_MESSAGE_CONTENT") text += chunk.delta;
          }
          if (!text) throw new Error("Expected streamed text");
        },
      );

      await runOperation("tanstack-text-operation", "text", async () => {
        const result = await ai.chat({
          adapter,
          threadId: "tanstack-text",
          stream: false,
          messages: [{ role: "user", content: "Say hello in two words." }],
          modelOptions: { max_output_tokens: 1000 },
        });
        const text = typeof result === "string" ? result : result.text;
        if (!text) throw new Error("Expected text output");
      });

      await runOperation(
        "tanstack-structured-operation",
        "structured",
        async () => {
          const result = await ai.chat({
            adapter,
            threadId: "tanstack-structured",
            messages: [
              { role: "user", content: "What is the capital of France?" },
            ],
            outputSchema: z.object({ capital: z.string() }),
          });
          if (typeof result?.capital !== "string") {
            throw new Error("Expected structured output");
          }
        },
      );

      await runOperation("tanstack-embed-operation", "embed", async () => {
        const result = await ai.embed({
          adapter: openai.openaiEmbedding(EMBEDDING_MODEL),
          input: ["Paris is sunny.", "Berlin is cloudy."],
          dimensions: 64,
        });
        if (result.embeddings.length !== 2) {
          throw new Error("Expected two embeddings");
        }
      });
    },
    metadata: { scenario: SCENARIO_NAME },
    projectNameBase: "e2e-tanstack-ai-instrumentation",
    rootName: ROOT_NAME,
  });
}
