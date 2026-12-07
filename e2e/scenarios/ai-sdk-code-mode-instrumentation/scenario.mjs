import assert from "node:assert/strict";
import { wrapAISDK } from "braintrust";
import { jsonSchema } from "ai";
import { runMain, runTracedScenario } from "../../helpers/provider-runtime.mjs";

const sdk = await import(process.env.AI_SDK_CODE_MODE_PACKAGE_NAME);
const codeMode = process.env.AI_SDK_MODE === "auto" ? sdk : wrapAISDK(sdk);
runMain(() =>
  runTracedScenario({
    projectNameBase: "ai-sdk-code-mode",
    rootName: "code-mode-v2",
    metadata: { scenario: "ai-sdk-code-mode-instrumentation" },
    callback: async () => {
      const value = await codeMode.experimental_runCodeMode({
        js: "return await tools.double({value: 4});",
        tools: {
          double: {
            inputSchema: jsonSchema({
              type: "object",
              properties: { value: { type: "number" } },
              required: ["value"],
            }),
            execute: ({ value }) => value * 2,
          },
        },
      });
      assert.equal(value, 8);
    },
  }),
);
