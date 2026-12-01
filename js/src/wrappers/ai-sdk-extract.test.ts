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
    ],
    fields: {
      contacts: { type: "list", items: "text" },
      vendor: { type: "text" },
    },
    headers: { authorization: "private" },
  };
  const result = {
    answers: {
      contacts: {
        type: "list",
        value: ["Ana"],
        items: [{ value: "Ana", confidence: 0.9 }],
      },
      vendor: { type: "text", value: null },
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
    input: {
      state: [
        { type: "file", data: "<omitted>", mediaType: "application/pdf" },
      ],
    },
    output: {
      answers: [
        { ...result.answers.contacts, id: "contacts" },
        { ...result.answers.vendor, id: "vendor" },
      ],
    },
  });
  expect(JSON.stringify(span)).not.toContain("private");
});
