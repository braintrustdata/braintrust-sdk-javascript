import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { initLogger, type TestBackgroundLogger } from "../logger/core";
import { _exportsForTestingOnly } from "../logger/testing";
import { configureNode } from "../node/config";
import { wrapAISDK } from "./ai-sdk/ai-sdk";

configureNode();

let logger: TestBackgroundLogger;
beforeEach(async () => {
  await _exportsForTestingOnly.simulateLoginForTests();
  logger = _exportsForTestingOnly.useTestBackgroundLogger();
  initLogger({ projectName: "ai-sdk-extract", projectId: "test-project-id" });
});
afterEach(() => {
  _exportsForTestingOnly.clearTestBackgroundLogger();
  vi.unstubAllEnvs();
});

test("keeps list and missing answers and omits inline document bytes", async () => {
  vi.stubEnv("BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS", "false");
  const params = {
    model: "scaledown/extract-1",
    state: [
      {
        type: "file",
        data: new Uint8Array([1, 2]),
        mediaType: "application/pdf",
      },
      { type: "text", text: "A😀" },
    ],
    referenceDate: "2026-12-01",
    reasoning: "low",
    maxOutputTokens: 10,
    fields: {
      contacts: { type: "list", items: "text" },
      vendor: {
        type: "text",
        private: "private",
        instructions: { example: "data:image/png;base64,AQID" },
      },
    },
    headers: { authorization: "private" },
  };
  const result = {
    response: { modelId: "scaledown/resolved-model" },
    answers: {
      contacts: {
        type: "list",
        value: ["Ana", "Bo", "Jo"],
        items: [
          {
            value: "private",
            confidence: 0,
            source: { type: "file", part: 0, private: "private" },
          },
          {},
          { source: null },
        ],
      },
      vendor: {
        type: "text",
        value: null,
        pNull: 0,
        guess: "A😀",
        source: { type: "text", part: 1, start: 0, end: 3 },
      },
    },
  };
  const promise = Promise.resolve(result);
  const extract = vi.fn((_params: typeof params) => promise);
  const wrapped = wrapAISDK({ experimental_extract: extract });
  expect(wrapped.experimental_extract(params)).toBe(promise);
  await promise;
  expect(extract.mock.calls[0][0]).toBe(params);
  const [span] = await logger.drain();
  expect(span).toMatchObject({
    metadata: { model: "resolved-model" },
    input: {
      reference_date: "2026-12-01",
      fields: [
        { id: "contacts", type: "list", items: "text" },
        { id: "vendor", type: "text", instructions: { example: "<omitted>" } },
      ],
      state: [
        { type: "file", data: "<omitted>", mediaType: "application/pdf" },
        { type: "text", text: "A😀" },
      ],
    },
    output: {
      answers: [
        {
          type: "list",
          id: "contacts",
          value: ["Ana", "Bo", "Jo"],
          items: [
            { confidence: 0, source: { type: "file", part: 0 } },
            {},
            { source: null },
          ],
        },
        {
          type: "text",
          id: "vendor",
          value: null,
          guess: "A😀",
          p_null: 0,
          source: { type: "text", part: 1, start: 0, end: 3 },
        },
      ],
    },
  });
  for (const key of [
    "private",
    "referenceDate",
    "maxOutputTokens",
    "reasoning",
    "pNull",
  ])
    expect(JSON.stringify(span)).not.toContain(key);
});
